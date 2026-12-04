import { randomUUID } from 'node:crypto'
import type { Prisma } from '../../generated/prisma/client.js'
import { prisma } from '../../db/prisma.js'
import { putObject, deleteObject } from '../assets/storage.js'
import { AppError } from '../errors.js'
import type {
  SubmissionKind,
  SubmissionStatus,
} from '../../http/schemas/submission.schemas.js'
import { createUploadToken } from './upload-token.js'
import { isDeadlineClosed } from './deadline.js'

export type CreateSubmissionInput = {
  workspaceId: string
  kind: SubmissionKind
  email?: string
  name?: string
  message?: string
  source?: string
  payload?: Record<string, unknown>
  locale?: 'en' | 'ar'
}

const submissionSelect = {
  id: true,
  kind: true,
  status: true,
  email: true,
  name: true,
  message: true,
  source: true,
  payload: true,
  locale: true,
  reviewedAt: true,
  reviewedById: true,
  decisionNote: true,
  rejectionReason: true,
  expertId: true,
  createdAt: true,
  updatedAt: true,
  notes: {
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      body: true,
      fromStatus: true,
      toStatus: true,
      createdAt: true,
      author: { select: { id: true, name: true } },
    },
  },
  attachments: {
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      kind: true,
      filename: true,
      mimeType: true,
      size: true,
      url: true,
      createdAt: true,
    },
  },
} satisfies Prisma.SubmissionSelect

type SubmissionRow = Prisma.SubmissionGetPayload<{ select: typeof submissionSelect }>

function serialise(row: SubmissionRow) {
  return {
    ...row,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    notes: row.notes.map((note) => ({ ...note, createdAt: note.createdAt.toISOString() })),
    attachments: row.attachments.map((attachment) => ({
      ...attachment,
      createdAt: attachment.createdAt.toISOString(),
    })),
  }
}

export type SubmissionView = ReturnType<typeof serialise>

export async function createSubmission(input: CreateSubmissionInput) {
  if (input.kind === 'JOB_APPLICATION') {
    const slug = input.payload?.vacancySlug
    const title = input.payload?.item
    if (slug !== undefined && (typeof slug !== 'string' || !slug.trim())) {
      throw new AppError(400, 'Choose a valid vacancy', 'INVALID_VACANCY')
    }
    // Generic open applications remain valid. Applications for a named role
    // must refer to a currently published vacancy in this workspace.
    if (slug || title) {
      const now = new Date()
      const vacancy = await prisma.contentItem.findFirst({
        where: {
          workspaceId: input.workspaceId, kind: 'VACANCY', status: 'PUBLISHED',
          publishedAt: { not: null, lte: now },
          OR: [{ scheduledUnpublishAt: null }, { scheduledUnpublishAt: { gt: now } }],
          ...(typeof slug === 'string' ? { slug } : { title: String(title) }),
        },
        select: { data: true },
      })
      if (!vacancy || isDeadlineClosed((vacancy.data as Record<string, unknown> | null)?.deadline, now)) {
        throw new AppError(409, 'This vacancy is no longer accepting applications', 'VACANCY_CLOSED')
      }
    }
  }
  const submission = await prisma.submission.create({
    data: {
      workspaceId: input.workspaceId,
      kind: input.kind,
      email: input.email ?? null,
      name: input.name ?? null,
      message: input.message ?? null,
      source: input.source ?? null,
      payload: input.payload ? (input.payload as Prisma.InputJsonValue) : undefined,
      locale: input.locale ?? 'en',
    },
    select: { id: true, kind: true, status: true, createdAt: true },
  })
  return {
    ...submission,
    createdAt: submission.createdAt.toISOString(),
    // Capability for the public form to attach a CV without a session.
    uploadToken: createUploadToken(submission.id),
  }
}

export type SubmissionListInput = {
  workspaceId: string
  kind?: SubmissionKind
  status?: SubmissionStatus
  page: number
  pageSize: number
}

export async function listSubmissions(input: SubmissionListInput) {
  const { workspaceId, kind, status, page, pageSize } = input
  const where: Prisma.SubmissionWhereInput = {
    workspaceId,
    ...(kind ? { kind } : {}),
    ...(status ? { status } : {}),
  }
  const [items, total] = await Promise.all([
    prisma.submission.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: submissionSelect,
    }),
    prisma.submission.count({ where }),
  ])
  return {
    items: items.map(serialise),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  }
}

export async function getSubmission(workspaceId: string, id: string) {
  const item = await prisma.submission.findFirst({ where: { id, workspaceId }, select: submissionSelect })
  return item ? serialise(item) : null
}

/* Only these moves are meaningful. In particular a submission cannot jump from
   NEW to APPROVED: somebody has to review it first. Reopening and archiving are
   allowed exits so a mistaken decision is never irreversible. */
const ALLOWED_TRANSITIONS: Record<SubmissionStatus, SubmissionStatus[]> = {
  NEW: ['IN_REVIEW', 'REJECTED', 'ARCHIVED'],
  IN_REVIEW: ['APPROVED', 'REJECTED', 'ARCHIVED'],
  APPROVED: ['ARCHIVED'],
  REJECTED: ['IN_REVIEW', 'ARCHIVED'],
  ARCHIVED: ['IN_REVIEW'],
}

const ACTIVITY_TYPE: Partial<Record<SubmissionStatus, 'SUBMISSION_REVIEWED' | 'SUBMISSION_APPROVED' | 'SUBMISSION_REJECTED'>> = {
  IN_REVIEW: 'SUBMISSION_REVIEWED',
  APPROVED: 'SUBMISSION_APPROVED',
  REJECTED: 'SUBMISSION_REJECTED',
}

export type DecideSubmissionInput = {
  id: string
  status: SubmissionStatus
  note?: string
  reason?: string
  actor: { id: string; name: string; workspaceId: string }
}

const EXPERT_KINDS: SubmissionKind[] = ['EXPERT_REGISTRATION', 'JOB_APPLICATION']

function text(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return null
  const trimmed = String(value).trim()
  return trimmed ? trimmed.slice(0, max) : null
}

async function linkExpert(
  tx: Prisma.TransactionClient,
  input: {
    submission: { kind: SubmissionKind; email: string | null; name: string | null; payload: Prisma.JsonValue | null }
    workspaceId: string
    cv: { url: string; filename: string } | null
  },
): Promise<string | null> {
  const email = input.submission.email?.trim().toLowerCase()
  if (!email) return null
  const payload = (input.submission.payload && typeof input.submission.payload === 'object' && !Array.isArray(input.submission.payload)
    ? input.submission.payload
    : {}) as Record<string, unknown>

  // Email is globally unique: link the existing record instead of creating a
  // duplicate. A person who applied twice is one Expert, not two.
  const existing = await tx.expert.findUnique({ where: { email } })
  if (existing) {
    if (input.cv && !existing.cvUrl) {
      await tx.expert.update({
        where: { id: existing.id },
        data: { cvUrl: input.cv.url, cvFilename: input.cv.filename },
      })
    }
    return existing.id
  }

  const sector =
    text(payload.sector, 120) ??
    text(payload.expertise, 120) ??
    text(payload.role, 120) ??
    (input.submission.kind === 'JOB_APPLICATION' ? 'Talent' : 'General')
  const created = await tx.expert.create({
    data: {
      workspaceId: input.workspaceId,
      name: text(input.submission.name, 160) ?? email.split('@')[0]!,
      email,
      sector,
      country: text(payload.country, 120),
      status: 'VETTED',
      vettedAt: new Date(),
      cvUrl: input.cv?.url ?? null,
      cvFilename: input.cv?.filename ?? null,
    },
    select: { id: true },
  })
  return created.id
}

/**
 * Apply a review decision atomically. Everything that makes the decision real —
 * status, audit note, activity entry and expert creation — commits together or
 * not at all. Email is deliberately outside the transaction.
 */
export async function decideSubmission(input: DecideSubmissionInput) {
  const current = await prisma.submission.findFirst({
    where: { id: input.id, workspaceId: input.actor.workspaceId },
    select: { status: true, kind: true, email: true, name: true, payload: true, expertId: true },
  })
  if (!current) throw new AppError(404, 'Submission not found', 'SUBMISSION_NOT_FOUND')

  if (current.status === input.status) {
    throw new AppError(409, `This submission is already ${input.status}`, 'SUBMISSION_ALREADY_IN_STATE')
  }
  if (!ALLOWED_TRANSITIONS[current.status].includes(input.status)) {
    throw new AppError(
      422,
      `Cannot move a submission from ${current.status} to ${input.status}`,
      'INVALID_TRANSITION',
    )
  }

  const note = input.note?.trim() ?? ''
  const reason = input.reason?.trim() ?? ''
  if ((input.status === 'IN_REVIEW' || input.status === 'APPROVED') && note.length < 3) {
    throw new AppError(422, 'A review note of at least 3 characters is required', 'REVIEW_NOTE_REQUIRED')
  }
  if (input.status === 'REJECTED' && reason.length < 3) {
    throw new AppError(422, 'A rejection reason of at least 3 characters is required', 'REJECTION_REASON_REQUIRED')
  }

  const now = new Date()
  const result = await prisma.$transaction(async (tx) => {
    const needsExpert = input.status === 'APPROVED' && EXPERT_KINDS.includes(current.kind)
    const cv = needsExpert
      ? await tx.submissionAttachment.findFirst({
          where: { submissionId: input.id, kind: 'CV' },
          orderBy: { createdAt: 'desc' },
        })
      : null
    const expertId = needsExpert
      ? await linkExpert(tx, {
          submission: {
            kind: current.kind,
            email: current.email,
            name: current.name,
            payload: current.payload,
          },
          workspaceId: input.actor.workspaceId,
          cv: cv ? { url: cv.url, filename: cv.filename } : null,
        })
      : current.expertId

    const updated = await tx.submission.update({
      where: { id: input.id },
      data: {
        status: input.status,
        reviewedAt: input.status === 'ARCHIVED' ? undefined : now,
        reviewedById: input.status === 'ARCHIVED' ? undefined : input.actor.id,
        ...(note ? { decisionNote: note } : {}),
        ...(reason ? { rejectionReason: reason } : {}),
        ...(expertId ? { expertId } : {}),
      },
      select: submissionSelect,
    })

    await tx.submissionNote.create({
      data: {
        submissionId: input.id,
        authorId: input.actor.id,
        fromStatus: current.status,
        toStatus: input.status,
        body: reason || note || input.status,
      },
    })

    const activityType = ACTIVITY_TYPE[input.status]
    if (activityType) {
      const subject = current.name?.trim() || current.email || input.id
      await tx.activityLog.create({
        data: {
          workspaceId: input.actor.workspaceId,
          type: activityType,
          message: `${input.status === 'APPROVED' ? 'Approved' : input.status === 'REJECTED' ? 'Rejected' : 'Reviewed'} submission: ${subject}`,
          userId: input.actor.id,
          metadata: {
            submissionId: input.id,
            kind: current.kind,
            from: current.status,
            to: input.status,
            ...(expertId ? { expertId } : {}),
          } satisfies Prisma.InputJsonValue,
        },
      })
    }

    return { submission: serialise(updated), expertId }
  })

  return result.submission
}

export async function deleteSubmission(workspaceId: string, id: string) {
  const attachments = await prisma.submissionAttachment.findMany({
    where: { submissionId: id },
    select: { storageKey: true },
  })
  await prisma.submission.delete({ where: { id, workspaceId } })
  // Best-effort: the rows are gone either way, and storage.deleteObject swallows
  // a missing object.
  await Promise.all(attachments.map((a) => deleteObject(a.storageKey)))
  return { deleted: true }
}

export async function countSubmissionsByStatus(workspaceId: string) {
  const counts = await prisma.submission.groupBy({
    by: ['status'],
    where: { workspaceId },
    _count: { id: true },
  })
  return counts.reduce((acc, c) => ({ ...acc, [c.status]: c._count.id }), {} as Record<string, number>)
}

export type AddSubmissionAttachmentInput = {
  submissionId: string
  kind?: 'CV' | 'DOCUMENT'
  filename: string
  mimeType: string
  bytes: Buffer
}

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

export async function addSubmissionAttachment(input: AddSubmissionAttachmentInput) {
  const submission = await prisma.submission.findUnique({
    where: { id: input.submissionId },
    select: { id: true },
  })
  if (!submission) throw new AppError(404, 'Submission not found', 'SUBMISSION_NOT_FOUND')
  if (input.bytes.length === 0) throw new AppError(400, 'The file is empty', 'EMPTY_FILE')
  if (input.bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new AppError(413, 'Files must be 10 MB or smaller', 'FILE_TOO_LARGE')
  }

  const safeName = input.filename.replace(/[^\w.\- ]/g, '_').slice(0, 120) || 'file'
  const key = `submissions/${input.submissionId}/${randomUUID()}-${safeName}`
  const stored = await putObject({ key, body: input.bytes, contentType: input.mimeType })
  try {
    const attachment = await prisma.submissionAttachment.create({
      data: {
        submissionId: input.submissionId,
        kind: input.kind ?? 'DOCUMENT',
        filename: safeName,
        storageKey: stored.key,
        url: stored.url,
        mimeType: input.mimeType,
        size: input.bytes.length,
      },
      select: { id: true, kind: true, filename: true, mimeType: true, size: true, url: true, createdAt: true },
    })
    return { ...attachment, createdAt: attachment.createdAt.toISOString() }
  } catch (error) {
    // Never leave an orphaned object if the database write fails.
    await deleteObject(stored.key)
    throw error
  }
}

export async function getSubmissionAttachment(submissionId: string, attachmentId: string) {
  return prisma.submissionAttachment.findFirst({
    where: { id: attachmentId, submissionId },
  })
}
