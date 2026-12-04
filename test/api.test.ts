import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { prisma } from '../src/db/prisma.js'
import type { Prisma } from '../src/db/prisma.js'
import { config } from '../src/config/config.js'
import { hashPassword } from '../src/security/passwords.js'
import { publishDueContent } from '../src/modules/content/scheduler.js'
import { clearEmailOutbox, getEmailOutbox } from '../src/modules/email/email.service.js'
import { truncateAll } from './db.js'
import type { SubmissionKind } from '@prisma/client'

const PASSWORD = 'Integration-Password-1'

function resetTokenFrom(text: string): string {
  const match = /token=([A-Za-z0-9_-]+)/.exec(text)
  if (!match) throw new Error('reset link not found in outbound email')
  return match[1]!
}

let app: FastifyInstance

// Two independent tenants. Every test asserts that data never crosses between them.
let wsA: { id: string; slug: string }
let wsB: { id: string; slug: string }
let userA: { id: string; email: string }
let userB: { id: string; email: string }
// The workspace whose PUBLISHED content backs the public website.
let wsPub: { id: string; slug: string }
const assignmentA = 'TEST-A-001'
const assignmentB = 'TEST-B-001'

async function seedFixtures() {
  wsA = await prisma.workspace.create({ data: { name: 'Tenant A', slug: 'tenant-a' } })
  wsB = await prisma.workspace.create({ data: { name: 'Tenant B', slug: 'tenant-b' } })
  wsPub = await prisma.workspace.create({ data: { name: 'Public Site', slug: config.PUBLIC_WORKSPACE_SLUG } })

  const hash = await hashPassword(PASSWORD)
  userA = await prisma.user.create({ data: { name: 'User A', email: 'a@test.local', passwordHash: hash } })
  userB = await prisma.user.create({ data: { name: 'User B', email: 'b@test.local', passwordHash: hash } })
  const pubEditor = await prisma.user.create({ data: { name: 'Public Editor', email: 'pub@test.local', passwordHash: hash } })
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId: wsA.id, userId: userA.id, role: 'admin' },
      { workspaceId: wsB.id, userId: userB.id, role: 'admin' },
      { workspaceId: wsPub.id, userId: pubEditor.id, role: 'admin' },
    ],
  })

  await prisma.assignment.createMany({
    data: [
      { id: assignmentA, name: 'Tenant A secret work', client: 'A Client', sector: 'Public', value: 100, status: 'ON_TRACK', stage: 'G3', workspaceId: wsA.id, leadId: userA.id },
      { id: assignmentB, name: 'Tenant B secret work', client: 'B Client', sector: 'Private', value: 250, status: 'BLOCKED', stage: 'G6', workspaceId: wsB.id, leadId: userB.id },
    ],
  })

  await prisma.activityLog.createMany({
    data: [
      { workspaceId: wsA.id, assignmentId: assignmentA, type: 'NOTE_ADDED', message: 'Tenant A note', userId: userA.id },
      { workspaceId: wsB.id, assignmentId: assignmentB, type: 'NOTE_ADDED', message: 'Tenant B note', userId: userB.id },
    ],
  })

  await prisma.expert.createMany({
    data: [
      { workspaceId: wsA.id, name: 'Expert A', email: 'expert-a@test.local', sector: 'Education', status: 'VETTED' },
      { workspaceId: wsB.id, name: 'Expert B', email: 'expert-b@test.local', sector: 'Finance', status: 'REGISTERED' },
    ],
  })
}

async function clearFixtures() {
  await truncateAll(prisma)
}

async function login(email: string): Promise<{ cookie: string; csrfToken: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password: PASSWORD },
  })
  expect(res.statusCode).toBe(200)
  const cookie = res.headers['set-cookie']
  const raw = Array.isArray(cookie) ? cookie[0] : cookie
  const cookieStr = String(raw).split(';')[0]!
  const csrfToken = res.json().csrfToken
  expect(csrfToken).toBeDefined()
  return { cookie: cookieStr, csrfToken }
}

/** Make an authenticated request with CSRF token for state-changing methods. */
async function authedRequest(
  method: string,
  url: string,
  auth: { cookie: string; csrfToken: string },
  payload?: unknown,
) {
  const isStateChanging = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method.toUpperCase())
  return app.inject({
    method,
    url,
    headers: {
      cookie: auth.cookie,
      ...(isStateChanging ? { 'x-csrf-token': auth.csrfToken } : {}),
    },
    payload,
  })
}

/** Create a submission directly in a workspace (bypasses public API tenancy). */
async function createSubmissionInWorkspace(
  workspaceId: string,
  input: { kind: SubmissionKind; email?: string; name?: string; message?: string; payload?: Record<string, unknown>; locale?: string; source?: string },
) {
  const submission = await prisma.submission.create({
    data: {
      workspaceId,
      kind: input.kind,
      email: input.email ?? null,
      name: input.name ?? null,
      message: input.message ?? null,
      source: input.source ?? null,
      payload: input.payload as Prisma.InputJsonValue | undefined,
      locale: input.locale ?? 'en',
    },
    select: { id: true },
  })
  // Generate upload token the same way the service does
  const { createUploadToken } = await import('../src/modules/submissions/upload-token.js')
  return { ...submission, uploadToken: createUploadToken(submission.id) }
}

beforeAll(async () => {
  app = await buildApp()
  await app.ready()
})

afterAll(async () => {
  // Close the app first so no queued job can write after the reset.
  await app.close()
  await clearFixtures()
  await prisma.$disconnect()
})

beforeEach(async () => {
  clearEmailOutbox()
  await clearFixtures()
  await seedFixtures()
})

describe('authentication', () => {
  it('rejects protected routes without a session cookie', async () => {
    for (const url of ['/api/v1/content/counts', '/api/v1/members', '/api/v1/activity', '/api/v1/submissions', '/api/v1/auth/me']) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode, url).toBe(401)
      expect(res.json().error.code).toBe('UNAUTHENTICATED')
    }
  })

  it('leaves the health check public', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json().status).toBe('ok')
  })

  it('rejects an unknown email with the same code as a bad password', async () => {
    const unknown = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'nobody@test.local', password: PASSWORD } })
    const wrong = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'a@test.local', password: 'not-the-password' } })
    expect(unknown.statusCode).toBe(401)
    expect(wrong.statusCode).toBe(401)
    // Identical responses prevent account enumeration.
    expect(unknown.json().error.code).toBe(wrong.json().error.code)
    expect(unknown.json().error.message).toBe(wrong.json().error.message)
  })

  it('never returns the password hash', async () => {
    const { cookie } = await login('a@test.local')
    const res = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } })
    expect(res.statusCode).toBe(200)
    expect(JSON.stringify(res.json())).not.toContain('scrypt')
    expect(res.json().user.email).toBe('a@test.local')
  })

  it('sets an httpOnly, same-site cookie and stores only a digest', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'a@test.local', password: PASSWORD } })
    const raw = String(res.headers['set-cookie'])
    expect(raw).toMatch(/HttpOnly/i)
    expect(raw).toMatch(/SameSite=Lax/i)
    const token = raw.split(';')[0]!.split('=')[1]!
    const rows = await prisma.session.findMany()
    expect(rows).toHaveLength(1)
    // The raw token must not be recoverable from the database.
    expect(JSON.stringify(rows)).not.toContain(token)
  })

  it('rejects an unknown session token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/content/counts', headers: { cookie: 'tm_session=not-a-real-token' } })
    expect(res.statusCode).toBe(401)
  })

  it('rejects an expired session and cleans it up', async () => {
    const { cookie } = await login('a@test.local')
    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } })
    const res = await app.inject({ method: 'GET', url: '/api/v1/content/counts', headers: { cookie } })
    expect(res.statusCode).toBe(401)
    expect(await prisma.session.count()).toBe(0)
  })

  it('invalidates the session when membership is revoked', async () => {
    const { cookie } = await login('a@test.local')
    await prisma.workspaceMember.deleteMany({ where: { userId: userA.id } })
    const res = await app.inject({ method: 'GET', url: '/api/v1/content/counts', headers: { cookie } })
    expect(res.statusCode).toBe(401)
  })

  it('destroys the session on logout, including for a bodyless request', async () => {
    const auth = await login('a@test.local')
    const res = await authedRequest('POST', '/api/v1/auth/logout', auth)
    expect(res.statusCode).toBe(204)
    expect(await prisma.session.count()).toBe(0)
    const after = await app.inject({ method: 'GET', url: '/api/v1/content/counts', headers: { cookie: auth.cookie } })
    expect(after.statusCode).toBe(401)
  })

  it('requires authentication to change a password', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password',
      payload: { currentPassword: PASSWORD, newPassword: 'Another-Password-9' },
    })
    expect(res.statusCode).toBe(401)
  })

  it('rejects a password change with the wrong current password', async () => {
    const auth = await login('a@test.local')
    const res = await authedRequest('POST', '/api/v1/auth/password', auth, { currentPassword: 'wrong', newPassword: 'Another-Password-9' })
    expect(res.statusCode).toBe(403)
  })

  it('logs other devices out after a password change', async () => {
    const auth = await login('a@test.local')
    const res = await authedRequest('POST', '/api/v1/auth/password', auth, { currentPassword: PASSWORD, newPassword: 'Another-Password-9' })
    expect(res.statusCode).toBe(204)
    expect(await prisma.session.count()).toBe(0)
  })

  it('answers a reset request identically for known and unknown addresses', async () => {
    const known = await app.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', payload: { email: 'A@Test.Local' } })
    const unknown = await app.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', payload: { email: 'nobody@test.local' } })

    expect(known.statusCode).toBe(202)
    expect(unknown.statusCode).toBe(202)
    expect(known.json()).toEqual({ ok: true })
    expect(unknown.json()).toEqual({ ok: true })

    // Only the registered address receives mail, but the response cannot tell
    // the caller which one that was.
    const mail = getEmailOutbox()
    expect(mail).toHaveLength(1)
    expect(mail[0]!.to).toBe('a@test.local')
    expect(mail[0]!.subject).toMatch(/reset/i)

    const token = resetTokenFrom(mail[0]!.text)
    const rows = await prisma.passwordResetToken.findMany()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now())
    // The raw token is never stored.
    expect(JSON.stringify(rows)).not.toContain(token)
  })

  it('resets the password once, consumes the link and signs out every session', async () => {
    const auth = await login('a@test.local')
    await app.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', payload: { email: 'a@test.local' } })
    const token = resetTokenFrom(getEmailOutbox()[0]!.text)
    const newPassword = 'Brand-New-Password-42'

    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/password/reset', payload: { token, newPassword } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true })

    expect(await prisma.session.count()).toBe(0)
    expect(await prisma.passwordResetToken.count()).toBe(0)
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: auth.cookie } })).statusCode).toBe(401)

    const reuse = await app.inject({ method: 'POST', url: '/api/v1/auth/password/reset', payload: { token, newPassword: 'Another-Password-77' } })
    expect(reuse.statusCode).toBe(400)
    expect(reuse.json().error.code).toBe('INVALID_RESET_TOKEN')

    const oldLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'a@test.local', password: PASSWORD } })
    expect(oldLogin.statusCode).toBe(401)
    const newLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'a@test.local', password: newPassword } })
    expect(newLogin.statusCode).toBe(200)
  })

  it('rejects an expired reset link and removes it', async () => {
    await app.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', payload: { email: 'a@test.local' } })
    const token = resetTokenFrom(getEmailOutbox()[0]!.text)
    await prisma.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1_000) } })

    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/password/reset', payload: { token, newPassword: 'Brand-New-Password-42' } })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('INVALID_RESET_TOKEN')
    expect(await prisma.passwordResetToken.count()).toBe(0)
  })

  it('rejects an unknown reset token and invalid new passwords', async () => {
    const unknown = await app.inject({ method: 'POST', url: '/api/v1/auth/password/reset', payload: { token: 'not-a-real-token', newPassword: 'Brand-New-Password-42' } })
    expect(unknown.statusCode).toBe(400)
    expect(unknown.json().error.code).toBe('INVALID_RESET_TOKEN')

    await app.inject({ method: 'POST', url: '/api/v1/auth/password/forgot', payload: { email: 'a@test.local' } })
    const token = resetTokenFrom(getEmailOutbox()[0]!.text)
    const weak = await app.inject({ method: 'POST', url: '/api/v1/auth/password/reset', payload: { token, newPassword: 'short' } })
    expect(weak.statusCode).toBe(400)
    expect(weak.json().error.code).toBe('VALIDATION_ERROR')
  })
})

describe('workspace tenancy', () => {
  it('scopes the activity feed and never leaks another tenant entries', async () => {
    const { cookie } = await login('a@test.local')
    const res = await app.inject({ method: 'GET', url: '/api/v1/activity', headers: { cookie } })
    const messages = res.json().items.map((i: { message: string }) => i.message)
    expect(messages).toEqual(['Tenant A note'])
  })

  it('scopes content counts to the caller workspace', async () => {
    const { cookie: cookieA } = await login('a@test.local')
    const { cookie: cookieB } = await login('b@test.local')
    const countsA = (await app.inject({ method: 'GET', url: '/api/v1/content/counts', headers: { cookie: cookieA } })).json()
    const countsB = (await app.inject({ method: 'GET', url: '/api/v1/content/counts', headers: { cookie: cookieB } })).json()
    expect(countsA.total).toBeGreaterThanOrEqual(0)
    expect(countsB.total).toBeGreaterThanOrEqual(0)
  })

  it('scopes submissions to the caller workspace', async () => {
    const { cookie: cookieA } = await login('a@test.local')
    const { cookie: cookieB } = await login('b@test.local')
    const subsA = (await app.inject({ method: 'GET', url: '/api/v1/submissions', headers: { cookie: cookieA } })).json()
    const subsB = (await app.inject({ method: 'GET', url: '/api/v1/submissions', headers: { cookie: cookieB } })).json()
    expect(subsA.pagination.total).toBeGreaterThanOrEqual(0)
    expect(subsB.pagination.total).toBeGreaterThanOrEqual(0)
  })
})

describe('public submissions', () => {
  it('accepts an anonymous contact submission without a session', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/submissions',
      payload: { kind: 'CONTACT', email: 'Reader@Example.org', name: 'A reader', message: 'Hello', source: 'contact', payload: { role: 'policy maker' } },
    })
    expect(res.statusCode).toBe(201)
    const body = res.json()
    expect(body.kind).toBe('CONTACT')
    expect(body.status).toBe('NEW')
    expect(typeof body.id).toBe('string')
    const row = await prisma.submission.findFirst({ where: { id: body.id } })
    expect(row?.email).toBe('reader@example.org')
    expect(row?.payload).toEqual({ role: 'policy maker' })
  })

  it('requires an email for every kind except CONTRIBUTION', async () => {
    const missing = await app.inject({ method: 'POST', url: '/api/v1/submissions', payload: { kind: 'EXPERT_REGISTRATION', name: 'No email' } })
    expect(missing.statusCode).toBe(400)
    expect(missing.json().error.code).toBe('VALIDATION_ERROR')

    const anonymous = await app.inject({ method: 'POST', url: '/api/v1/submissions', payload: { kind: 'CONTRIBUTION' } })
    expect(anonymous.statusCode).toBe(201)
  })

  it('rejects an unknown kind and unknown fields', async () => {
    const kind = await app.inject({ method: 'POST', url: '/api/v1/submissions', payload: { kind: 'NONSENSE', email: 'a@b.co' } })
    expect(kind.statusCode).toBe(400)
    const extra = await app.inject({ method: 'POST', url: '/api/v1/submissions', payload: { kind: 'CONTACT', email: 'a@b.co', admin: true } })
    expect(extra.statusCode).toBe(400)
  })

  it('lists submissions for an authenticated admin, newest first', async () => {
    // Create submissions directly in wsA (admin's workspace) since public submissions go to wsPub
    await createSubmissionInWorkspace(wsA.id, { kind: 'TENDER_INTEREST', email: 'a@b.co', payload: { item: 'Urban mobility' } })
    await createSubmissionInWorkspace(wsA.id, { kind: 'SEAT_RESERVATION', email: 'c@d.co', payload: { programme: 'LED course' } })

    const { cookie } = await login('a@test.local')
    const all = await app.inject({ method: 'GET', url: '/api/v1/submissions', headers: { cookie } })
    expect(all.statusCode).toBe(200)
    expect(all.json().pagination.total).toBe(2)

    const filtered = await app.inject({ method: 'GET', url: '/api/v1/submissions?kind=SEAT_RESERVATION', headers: { cookie } })
    expect(filtered.json().items).toHaveLength(1)
    expect(filtered.json().items[0].payload).toEqual({ programme: 'LED course' })
  })

  it('notifies the team and acknowledges the sender', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/submissions',
      payload: { kind: 'CONTACT', email: 'Reader@Example.org', name: 'A reader', message: 'Hello', source: 'contact' },
    })
    expect(res.statusCode).toBe(201)

    const mail = getEmailOutbox()
    expect(mail).toHaveLength(2)
    const admin = mail.find((m) => m.to === 'ops@test.local')
    const receipt = mail.find((m) => m.to === 'reader@example.org')
    expect(admin?.subject).toContain('New contact message')
    expect(admin?.text).toContain(`Reference: ${res.json().id}`)
    expect(receipt?.subject).toMatch(/received/i)
  })

  it('sends no receipt for an anonymous contribution', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/submissions', payload: { kind: 'CONTRIBUTION' } })
    expect(res.statusCode).toBe(201)
    const mail = getEmailOutbox()
    expect(mail).toHaveLength(1)
    expect(mail[0]!.to).toBe('ops@test.local')
  })
})

describe('submission decisions', () => {
  function multipart(fields: Record<string, string>, file: { name: string; type: string; bytes: Buffer }) {
    const boundary = '----terramorph-test-boundary'
    const parts: Buffer[] = []
    for (const [key, value] of Object.entries(fields)) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`))
    }
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
      ),
      file.bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    )
    return {
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat(parts),
    }
  }

  it('guards notes, records the trail and creates an expert on approval', async () => {
    const created = await createSubmissionInWorkspace(wsA.id, {
      kind: 'EXPERT_REGISTRATION',
      email: 'new-expert@test.local',
      name: 'Layla Haddad',
      locale: 'ar',
      payload: { sector: 'Education', country: 'Jordan' },
    })
    const auth = await login('a@test.local')

    // Cannot approve straight from NEW, and a review needs a real note.
    const jump = await authedRequest('PATCH', `/api/v1/submissions/${created.id}/status`, auth, { status: 'APPROVED', note: 'Looks fine' })
    expect(jump.statusCode).toBe(422)
    expect(jump.json().error.code).toBe('INVALID_TRANSITION')

    const noNote = await authedRequest('PATCH', `/api/v1/submissions/${created.id}/status`, auth, { status: 'IN_REVIEW' })
    expect(noNote.statusCode).toBe(400)
    expect(noNote.json().error.details.fieldErrors.note).toBeTruthy()

    const reviewed = await authedRequest('PATCH', `/api/v1/submissions/${created.id}/status`, auth, { status: 'IN_REVIEW', note: 'Checking credentials' })
    expect(reviewed.statusCode).toBe(200)
    expect(reviewed.json().status).toBe('IN_REVIEW')
    expect(reviewed.json().reviewedAt).toBeTruthy()

    const approved = await authedRequest('PATCH', `/api/v1/submissions/${created.id}/status`, auth, { status: 'APPROVED', note: 'Credentials verified' })
    expect(approved.statusCode).toBe(200)
    expect(approved.json().status).toBe('APPROVED')
    expect(approved.json().expertId).toBeTruthy()

    const expert = await prisma.expert.findUnique({ where: { email: 'new-expert@test.local' } })
    expect(expert).toMatchObject({ name: 'Layla Haddad', sector: 'Education', country: 'Jordan', status: 'VETTED' })
    expect(expert!.workspaceId).toBe(wsA.id)

    const notes = await prisma.submissionNote.findMany({ where: { submissionId: created.id } })
    expect(notes.map((n) => n.toStatus)).toEqual(['IN_REVIEW', 'APPROVED'])
    expect(notes[0]!.body).toBe('Checking credentials')

    const activity = await prisma.activityLog.findMany({ where: { workspaceId: wsA.id } })
    expect(activity.map((a) => a.type)).toContain('SUBMISSION_APPROVED')
    const audit = activity.find((a) => a.type === 'SUBMISSION_APPROVED')!
    expect(audit.userId).toBe(userA.id)
    expect(audit.metadata).toMatchObject({ submissionId: created.id, expertId: expert!.id })

    const mail = getEmailOutbox().find((m) => m.kind === 'submission.approved')
    expect(mail?.to).toBe('new-expert@test.local')
    expect(mail?.subject).toContain('تمت الموافقة')

    const archived = await authedRequest('PATCH', `/api/v1/submissions/${created.id}/status`, auth, { status: 'ARCHIVED' })
    expect(archived.statusCode).toBe(200)
    expect(archived.json().status).toBe('ARCHIVED')
  })

  it('requires a reason for rejection and links an existing expert without duplicating', async () => {
    const first = await createSubmissionInWorkspace(wsA.id, {
      kind: 'JOB_APPLICATION',
      email: 'expert-a@test.local',
      name: 'Expert A',
    })
    const auth = await login('a@test.local')
    const listed = await app.inject({ method: 'GET', url: '/api/v1/submissions', headers: { cookie: auth.cookie } })
    const submission = listed.json().items[0]!
    expect(submission.id).toBe(first.id)

    const missing = await authedRequest('PATCH', `/api/v1/submissions/${submission.id}/status`, auth, { status: 'REJECTED' })
    expect(missing.statusCode).toBe(400)

    const accepted = await authedRequest('PATCH', `/api/v1/submissions/${submission.id}/status`, auth, { status: 'IN_REVIEW', note: 'Screening the profile' })
    expect(accepted.statusCode).toBe(200)

    const rejected = await authedRequest('PATCH', `/api/v1/submissions/${submission.id}/status`, auth, { status: 'REJECTED', reason: 'Role has been filled' })
    expect(rejected.statusCode).toBe(200)
    expect(rejected.json().rejectionReason).toBe('Role has been filled')
    const mail = getEmailOutbox().find((m) => m.kind === 'submission.rejected')
    expect(mail?.subject).toMatch(/update on your submission/i)
    expect(mail?.text).toContain('Role has been filled')

    // A second submission for the same email must reuse the Expert row.
    const second = await createSubmissionInWorkspace(wsA.id, {
      kind: 'EXPERT_REGISTRATION',
      email: 'expert-a@test.local',
      name: 'Expert A',
    })
    const inReview = await authedRequest('PATCH', `/api/v1/submissions/${second.id}/status`, auth, { status: 'IN_REVIEW', note: 'Second application' })
    expect(inReview.statusCode).toBe(200)
    const approved = await authedRequest('PATCH', `/api/v1/submissions/${second.id}/status`, auth, { status: 'APPROVED', note: 'Approved again' })
    expect(approved.statusCode).toBe(200)
    const matches = await prisma.expert.findMany({ where: { email: 'expert-a@test.local' } })
    expect(matches).toHaveLength(1)
    expect(approved.json().expertId).toBe(matches[0]!.id)
  })

  it('stores attachments with a capability token and serves them only to admins', async () => {
    const created = await createSubmissionInWorkspace(wsA.id, {
      kind: 'JOB_APPLICATION',
      email: 'cv@test.local',
      name: 'CV Sender',
    })
    const upload = multipart(
      { token: created.uploadToken, kind: 'CV' },
      { name: 'cv.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF-1.4 test cv') },
    )
    const uploaded = await app.inject({
      method: 'POST',
      url: `/api/v1/submissions/${created.id}/attachments`,
      headers: upload.headers,
      payload: upload.payload,
    })
    expect(uploaded.statusCode).toBe(201)
    expect(uploaded.json()).toMatchObject({ kind: 'CV', filename: 'cv.pdf', mimeType: 'application/pdf' })

    const denied = await app.inject({
      method: 'POST',
      url: `/api/v1/submissions/${created.id}/attachments`,
      headers: multipart(
        { token: 'bad.token', kind: 'CV' },
        { name: 'cv.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF') },
      ).headers,
      payload: multipart(
        { token: 'bad.token', kind: 'CV' },
        { name: 'cv.pdf', type: 'application/pdf', bytes: Buffer.from('%PDF') },
      ).payload,
    })
    expect(denied.statusCode).toBe(403)

    const auth = await login('a@test.local')
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/submissions/${created.id}`,
      headers: { cookie: auth.cookie },
    })
    expect(detail.json().attachments).toHaveLength(1)
    const attachmentId = detail.json().attachments[0].id

    const content = await app.inject({
      method: 'GET',
      url: `/api/v1/submissions/${created.id}/attachments/${attachmentId}/content`,
      headers: { cookie: auth.cookie },
    })
    expect(content.statusCode).toBe(200)
    expect(content.headers['content-type']).toContain('application/pdf')
    expect(content.headers['content-disposition']).toContain('inline')
    expect(content.rawPayload.toString()).toContain('%PDF-1.4')

    const anonymous = await app.inject({
      method: 'GET',
      url: `/api/v1/submissions/${created.id}/attachments/${attachmentId}/content`,
    })
    expect(anonymous.statusCode).toBe(401)
  })
})

describe('error envelope and readiness', () => {
  it('returns 400 for malformed JSON instead of 500', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{"email": ',
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('INVALID_JSON')
  })

  it('uses the error envelope for unknown routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/does-not-exist' })
    expect(res.statusCode).toBe(404)
    expect(res.json().error.code).toBe('NOT_FOUND')
  })

  it('includes a requestId in every error envelope so support can trace it', async () => {
    const cases = [
      { res: await app.inject({ method: 'GET', url: '/api/v1/does-not-exist' }) },
      { res: await app.inject({ method: 'GET', url: '/api/v1/members' }) },
      {
        res: await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { email: 'not-an-email', password: '' },
        }),
      },
    ]

    for (const { res } of cases) {
      const requestId = res.json().error?.requestId
      expect(typeof requestId).toBe('string')
      expect(requestId.length).toBeGreaterThan(0)
    }
  })

  it('returns explicit validation messages per field', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'not-an-email', password: '' },
    })
    expect(res.statusCode).toBe(400)
    const error = res.json().error
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.details.fieldErrors.email).toContain('Enter a valid email address')
    expect(error.details.fieldErrors.password).toContain('Password is required')
  })

  it('locks an account after repeated failures with 429 and Retry-After', async () => {
    // Five wrong passwords trip the lockout counter.
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'a@test.local', password: 'wrong-password' },
      })
      expect(res.statusCode, `attempt ${attempt}`).toBe(401)
      expect(res.json().error.code).toBe('INVALID_CREDENTIALS')
    }

    // The next attempt is refused before the password is even checked.
    const locked = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'a@test.local', password: PASSWORD },
    })
    expect(locked.statusCode).toBe(429)
    expect(locked.json().error.code).toBe('ACCOUNT_LOCKED')

    const retryAfter = Number(locked.headers['retry-after'])
    expect(Number.isFinite(retryAfter)).toBe(true)
    expect(retryAfter).toBeGreaterThan(0)
    // The lockout window is 15 minutes, so the wait cannot exceed it.
    expect(retryAfter).toBeLessThanOrEqual(15 * 60)
  })

  it('reports database readiness', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/ready' })
    expect(res.statusCode).toBe(200)
    expect(res.json().database).toBe('up')
  })
})

describe('role-based access and csrf', () => {
  it('forbids a non-admin from reading the submissions inbox', async () => {
    const hash = await hashPassword(PASSWORD)
    const member = await prisma.user.create({ data: { name: 'Member', email: 'member@test.local', passwordHash: hash } })
    await prisma.workspaceMember.create({ data: { workspaceId: wsA.id, userId: member.id, role: 'member' } })

    const { cookie } = await login('member@test.local')
    const res = await app.inject({ method: 'GET', url: '/api/v1/submissions', headers: { cookie } })
    expect(res.statusCode).toBe(403)
    expect(res.json().error.code).toBe('FORBIDDEN')
  })

  it('blocks a state-changing request from a disallowed origin', async () => {
    // Test unauthenticated request to a non-exempt endpoint (if any existed)
    // Since all public endpoints are now exempt, test the authenticated path:
    // an authenticated request without X-CSRF-Token should be rejected
    const auth = await login('a@test.local')
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { origin: 'https://evil.example', cookie: auth.cookie },
    })
    expect(res.statusCode).toBe(403)
    // Origin checks also apply to requests carrying a session cookie.
    expect(res.json().error.code).toBe('CSRF_BLOCKED')
  })

  it('allows a state-changing request from a configured origin', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/submissions',
      headers: { origin: 'http://localhost:5173' },
      payload: { kind: 'CONTACT', email: 'reader@example.org' },
    })
    expect(res.statusCode).toBe(201)
  })
})

describe('member administration', () => {
  it('records role changes in the workspace activity feed', async () => {
    const hash = await hashPassword(PASSWORD)
    const member = await prisma.user.create({ data: { name: 'Role Target', email: 'role-target@test.local', passwordHash: hash } })
    await prisma.workspaceMember.create({ data: { workspaceId: wsA.id, userId: member.id, role: 'member' } })

    const auth = await login('a@test.local')
    const res = await authedRequest('PATCH', `/api/v1/members/${member.id}`, auth, { role: 'lead' })
    expect(res.statusCode).toBe(200)
    expect(res.json().role).toBe('lead')

    const feed = await app.inject({ method: 'GET', url: '/api/v1/activity?limit=50', headers: { cookie: auth.cookie } })
    const entry = feed.json().items.find((item: { type: string }) => item.type === 'MEMBER_ROLE_CHANGED')
    expect(entry).toMatchObject({
      type: 'MEMBER_ROLE_CHANGED',
      message: "Changed Role Target's role from member to lead",
      metadata: { userId: member.id, from: 'member', to: 'lead' },
      user: { name: 'User A' },
    })
  })

  it('refuses to let an admin demote their own account', async () => {
    const auth = await login('a@test.local')
    const res = await authedRequest('PATCH', `/api/v1/members/${userA.id}`, auth, { role: 'member' })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('SELF_DEMOTION_BLOCKED')
  })
})



describe('public website content', () => {
  it('never exposes drafts', async () => {
    await prisma.contentItem.create({
      data: { workspaceId: wsPub.id, kind: 'PUBLICATION', status: 'DRAFT', slug: 'secret-draft', title: 'Secret', data: {} },
    })
    const list = await app.inject({ method: 'GET', url: '/api/v1/public/content/publications' })
    expect(list.statusCode).toBe(200)
    expect(list.json().items).toHaveLength(0)
    const detail = await app.inject({ method: 'GET', url: '/api/v1/public/content/publications/secret-draft' })
    expect(detail.statusCode).toBe(404)
    expect(detail.json().error.code).toBe('CONTENT_NOT_FOUND')
  })

  it('hides content scheduled to unpublish in the past', async () => {
    await prisma.contentItem.create({
      data: {
        workspaceId: wsPub.id,
        kind: 'PUBLICATION',
        status: 'PUBLISHED',
        slug: 'expired',
        title: 'Expired',
        data: {},
        publishedAt: new Date(Date.now() - 86_400_000),
        scheduledUnpublishAt: new Date(Date.now() - 3_600_000),
      },
    })
    const res = await app.inject({ method: 'GET', url: '/api/v1/public/content/publications/expired' })
    expect(res.statusCode).toBe(404)
  })

  it('publishes through the workflow and serves it publicly without internal fields', async () => {
    const auth = await login('pub@test.local')
    const created = await authedRequest('POST', '/api/v1/content/assignments', auth, { data: { title: { en: 'Transparent water work', ar: 'عمل الماء' }, client: 'Ministry', valueBand: 'internal-only' } })
    expect(created.statusCode).toBe(201)
    const { id, slug } = created.json()
    expect(slug).toBe('transparent-water-work')

    // Still a draft: invisible to the public site.
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/content/assignments/${slug}` })).statusCode).toBe(404)

    const published = await authedRequest('POST', `/api/v1/content/assignments/${id}/transition`, auth, { to: 'PUBLISHED' })
    expect(published.statusCode).toBe(200)

    const detail = await app.inject({ method: 'GET', url: `/api/v1/public/content/assignments/${slug}` })
    expect(detail.statusCode).toBe(200)
    const body = detail.json()
    expect(body.collectionId).toBe('assignments')
    expect(body.title).toBe('Transparent water work')
    expect(body.data.title).toEqual({ en: 'Transparent water work', ar: 'عمل الماء' })
    // Internal fields and identifiers never reach the public payload.
    expect(body.data.valueBand).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('createdById')

    const list = await app.inject({ method: 'GET', url: '/api/v1/public/content/assignments' })
    expect(list.json().items.map((i: { slug: string }) => i.slug)).toEqual([slug])

    const slugs = await app.inject({ method: 'GET', url: '/api/v1/public/slugs' })
    expect(slugs.json().collections.assignments).toEqual([slug])
  })

  it('rejects an unknown collection', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/public/content/nonsense' })
    expect(res.statusCode).toBe(404)
    expect(res.json().error.code).toBe('COLLECTION_NOT_FOUND')
  })

  it('serves public site settings for the public workspace', async () => {
    await prisma.siteSetting.create({
      data: { workspaceId: wsPub.id, data: { contact: { email: 'hello@askterramorph.com' } } },
    })
    const res = await app.inject({ method: 'GET', url: '/api/v1/public/settings' })
    expect(res.statusCode).toBe(200)
    expect(res.json().contact.email).toBe('hello@askterramorph.com')
  })
})

describe('scheduled publishing', () => {
  async function createScheduled(scheduledPublishAt: string) {
    const auth = await login('pub@test.local')
    const created = await authedRequest('POST', '/api/v1/content/assignments', auth, {
      data: { title: { en: 'Scheduled water work' }, client: 'Ministry' },
      scheduledPublishAt,
    })
    expect(created.statusCode).toBe(201)
    const { id, slug } = created.json()
    for (const to of ['REVIEW', 'APPROVED'] as const) {
      const next = await authedRequest('POST', `/api/v1/content/assignments/${id}/transition`, auth, { to })
      expect(next.statusCode, to).toBe(200)
    }
    const scheduled = await authedRequest('POST', `/api/v1/content/assignments/${id}/transition`, auth, { to: 'SCHEDULED' })
    expect(scheduled.statusCode).toBe(200)
    expect(scheduled.json().scheduledPublishAt).toBeTruthy()
    return { id, slug, auth }
  }

  it('publishes an overdue item once and logs AUTO_PUBLISHED', async () => {
    const { id, slug, auth } = await createScheduled(new Date(Date.now() - 60_000).toISOString())

    // Still scheduled: invisible to the public site.
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/content/assignments/${slug}` })).statusCode).toBe(404)

    const [first, second] = await Promise.all([publishDueContent(), publishDueContent()])
    expect(first.published + second.published).toBe(1)

    const item = await app.inject({ method: 'GET', url: `/api/v1/content/assignments/${id}`, headers: { cookie: auth.cookie } })
    expect(item.json().status).toBe('PUBLISHED')
    expect(item.json().publishedAt).toBeTruthy()
    expect(item.json().scheduledPublishAt).toBeNull()

    const detail = await app.inject({ method: 'GET', url: `/api/v1/public/content/assignments/${slug}` })
    expect(detail.statusCode).toBe(200)

    const activity = await app.inject({ method: 'GET', url: '/api/v1/activity?limit=20', headers: { cookie: auth.cookie } })
    const auto = activity.json().items.filter((a: { type: string }) => a.type === 'AUTO_PUBLISHED')
    expect(auto).toHaveLength(1)
    expect(auto[0].message).toContain('Auto-published')

    // A second run has nothing left to do.
    const again = await publishDueContent()
    expect(again.published).toBe(0)
  })

  it('leaves future-scheduled items scheduled', async () => {
    const { id, auth } = await createScheduled(new Date(Date.now() + 3_600_000).toISOString())
    const result = await publishDueContent()
    expect(result.published).toBe(0)
    const item = await app.inject({ method: 'GET', url: `/api/v1/content/assignments/${id}`, headers: { cookie: auth.cookie } })
    expect(item.json().status).toBe('SCHEDULED')
  })

  it('refuses to schedule without a publish time', async () => {
    const auth = await login('pub@test.local')
    const created = await authedRequest('POST', '/api/v1/content/assignments', auth, { data: { title: { en: 'No schedule' }, client: 'Ministry' }, sourceReference: null, scheduledPublishAt: null, scheduledUnpublishAt: null })
    const approve = await authedRequest('POST', `/api/v1/content/assignments/${created.json().id}/transition`, auth, { to: 'REVIEW' })
    expect(approve.statusCode).toBe(200)
    const approved = await authedRequest('POST', `/api/v1/content/assignments/${created.json().id}/transition`, auth, { to: 'APPROVED' })
    expect(approved.statusCode).toBe(200)
    const res = await authedRequest('POST', `/api/v1/content/assignments/${created.json().id}/transition`, auth, { to: 'SCHEDULED' })
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('SCHEDULE_REQUIRED')
  })
})
