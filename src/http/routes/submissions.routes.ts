import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { config } from '../../config/config.js'
import { prisma } from '../../db/prisma.js'
import { enqueueJob } from '../../lib/job-queue.js'
import { readObject } from '../../modules/assets/storage.js'
import { notifySubmissionCreated } from '../../modules/notifications/submission-notifications.js'
import { notifySubmissionDecision } from '../../modules/notifications/submission-decision-notifications.js'
import { verifyTurnstileToken, validateTurnstileResult, getClientIp } from '../../lib/turnstile.js'
import {
  addSubmissionAttachment,
  createSubmission,
  decideSubmission,
  deleteSubmission,
  getSubmission,
  getSubmissionAttachment,
  listSubmissions,
  countSubmissionsByStatus,
} from '../../modules/submissions/submissions.service.js'
import { verifyUploadToken } from '../../modules/submissions/upload-token.js'
import { principalOf, requireAuth, requireRole } from '../middleware/requireAuth.js'
import { sendError } from '../helpers/error-envelope.js'
import {
  createSubmissionSchema,
  decideSubmissionSchema,
  listSubmissionsSchema,
} from '../schemas/submission.schemas.js'

const submissionParamsSchema = z.object({ id: z.string().min(1).max(50) })
const attachmentParamsSchema = submissionParamsSchema.extend({ attachmentId: z.string().min(1).max(50) })

// Cache the public workspace ID at startup; it never changes within a process.
// In test mode the database is reset between tests, so we must not cache.
let publicWorkspaceId: string | null = null

async function getPublicWorkspaceId(): Promise<string> {
  if (publicWorkspaceId && !config.isTest) return publicWorkspaceId
  const ws = await prisma.workspace.findUnique({ where: { slug: config.PUBLIC_WORKSPACE_SLUG }, select: { id: true } })
  if (!ws) throw new Error(`Public workspace "${config.PUBLIC_WORKSPACE_SLUG}" not found`)
  if (!config.isTest) publicWorkspaceId = ws.id
  return ws.id
}

export async function registerSubmissionRoutes(app: FastifyInstance) {
  // Public: the marketing site has no session, so this is the one write endpoint
  // that is deliberately unauthenticated. It is covered by rate limits
  // and the Origin CSRF check. Submissions are tenant-scoped to the public workspace.
  app.post(
    '/api/v1/submissions',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '15 minutes',
        },
      },
    },
    async (request, reply) => {
      const body = createSubmissionSchema.parse(request.body)
      const { cfTurnstileResponse, ...submissionData } = body as { cfTurnstileResponse?: string } & typeof body

      // Verify Turnstile token (only when configured; unset secret means it's optional)
      if (!config.isTest && config.TURNSTILE_SECRET) {
        const clientIp = getClientIp(request)
        let result
        try {
          result = await verifyTurnstileToken(cfTurnstileResponse ?? '', clientIp)
        } catch {
          return sendError(reply, 403, request.id, 'TURNSTILE_ERROR', 'Turnstile verification failed')
        }
        const allowedHostnames = new Set(config.TURNSTILE_HOSTNAMES)
        if (!validateTurnstileResult(result, 'contact', allowedHostnames)) {
          return sendError(reply, 403, request.id, 'TURNSTILE_INVALID', 'Invalid Turnstile token')
        }
      }

      const workspaceId = await getPublicWorkspaceId()
      const created = await createSubmission({ ...submissionData, workspaceId })
      await enqueueJob('submission.notifications', () =>
        notifySubmissionCreated(
          {
            ...created,
            email: submissionData.email ?? null,
            name: submissionData.name ?? null,
            message: submissionData.message ?? null,
            source: submissionData.source ?? null,
            payload: submissionData.payload ?? null,
            locale: submissionData.locale,
          },
          request.log,
        ),
      )
      return reply.status(201).send(created)
    },
  )

  // The inbox holds every tenant's inbound mail, so it is admin-only.
  app.get('/api/v1/submissions', { preHandler: [requireAuth, requireRole('admin')] }, async (request, reply) => {
    const query = listSubmissionsSchema.parse(request.query)
    const principal = principalOf(request)
    return reply.send(await listSubmissions({ ...query, workspaceId: principal.workspaceId }))
  })

  app.get('/api/v1/submissions/stats', { preHandler: [requireAuth, requireRole('admin')] }, async (request, reply) => {
    const principal = principalOf(request)
    return reply.send(await countSubmissionsByStatus(principal.workspaceId))
  })

  app.get('/api/v1/submissions/:id', { preHandler: [requireAuth, requireRole('admin')] }, async (request, reply) => {
    const { id } = submissionParamsSchema.parse(request.params)
    const principal = principalOf(request)
    const item = await getSubmission(principal.workspaceId, id)
    if (!item) return sendError(reply, 404, request.id, 'SUBMISSION_NOT_FOUND', 'Submission not found')
    return reply.send(item)
  })

  /* A decision is a business action, not a label change. The service validates
     the transition, writes the audit trail and creates or links an Expert. */
  app.patch('/api/v1/submissions/:id/status', { preHandler: [requireAuth, requireRole('admin')] }, async (request, reply) => {
    const { id } = submissionParamsSchema.parse(request.params)
    const body = decideSubmissionSchema.parse(request.body)
    const principal = principalOf(request)
    const updated = await decideSubmission({
      id,
      status: body.status,
      note: body.note,
      reason: body.reason,
      actor: { id: principal.userId, name: principal.name, workspaceId: principal.workspaceId },
    })

    if (updated.status === 'APPROVED' || updated.status === 'REJECTED') {
      await enqueueJob('submission.decision_email', () =>
        notifySubmissionDecision(
          {
            id: updated.id,
            kind: updated.kind,
            email: updated.email,
            name: updated.name,
            locale: updated.locale === 'ar' ? 'ar' : 'en',
            status: updated.status,
            decisionNote: updated.decisionNote,
            rejectionReason: updated.rejectionReason,
            reviewedAt: updated.reviewedAt ?? new Date().toISOString(),
          },
          request.log,
        ),
      )
    }
    return reply.send(updated)
  })

  app.delete('/api/v1/submissions/:id', { preHandler: [requireAuth, requireRole('admin')] }, async (request, reply) => {
    const { id } = submissionParamsSchema.parse(request.params)
    const principal = principalOf(request)
    await deleteSubmission(principal.workspaceId, id)
    return reply.send({ deleted: true })
  })

  /* CV/document upload from the public form. The capability token is minted by
     the create endpoint, so only a visitor who just created this submission can
     attach a file to it. */
  app.post('/api/v1/submissions/:id/attachments', { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const { id } = submissionParamsSchema.parse(request.params)
    let token = ''
    let kind: 'CV' | 'DOCUMENT' = 'DOCUMENT'
    let file: { filename: string; mimetype: string; bytes: Buffer } | undefined

    for await (const part of request.parts()) {
      if (part.type === 'file') {
        file = {
          filename: part.filename,
          mimetype: part.mimetype,
          bytes: await part.toBuffer(),
        }
      } else if (part.fieldname === 'token') {
        token = String(part.value ?? '')
      } else if (part.fieldname === 'kind' && (part.value === 'CV' || part.value === 'DOCUMENT')) {
        kind = part.value
      }
    }

    if (!token || !verifyUploadToken(id, token)) {
      return sendError(reply, 403, request.id, 'INVALID_UPLOAD_TOKEN', 'Upload link is invalid or has expired')
    }
    if (!file) {
      return sendError(reply, 400, request.id, 'FILE_REQUIRED', 'Choose a file to upload')
    }
    const attachment = await addSubmissionAttachment({
      submissionId: id,
      kind,
      filename: file.filename,
      mimeType: file.mimetype,
      bytes: file.bytes,
    })
    return reply.status(201).send(attachment)
  })

  /* Internal viewer. Files are never exposed as public URLs: the browser asks
     the authenticated API for the bytes, so a CV cannot be scraped by guessing
     an object key. */
  app.get(
    '/api/v1/submissions/:id/attachments/:attachmentId/content',
    { preHandler: [requireAuth, requireRole('admin')] },
    async (request, reply) => {
      const { id, attachmentId } = attachmentParamsSchema.parse(request.params)
      const attachment = await getSubmissionAttachment(id, attachmentId)
      if (!attachment) {
        return sendError(reply, 404, request.id, 'ATTACHMENT_NOT_FOUND', 'Attachment not found')
      }
      const stored = await readObject(attachment.storageKey, attachment.mimeType)
      const safeName = attachment.filename.replace(/"/g, '')
      const isPdf = attachment.mimeType === 'application/pdf'
      return reply
        .header('Content-Type', stored.contentType)
        .header('Content-Disposition', `${isPdf ? 'inline' : 'attachment'}; filename="${safeName}"`)
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .send(stored.bytes)
    },
  )
}
