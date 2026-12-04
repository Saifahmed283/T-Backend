import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import { describe, expect, it, vi } from 'vitest'
vi.mock('../../src/config/config.js', () => ({ config: { CORS_ORIGINS: ['https://site.example'] } }))
vi.mock('../../src/modules/auth/auth.service.js', () => ({ verifyCsrfToken: vi.fn(async (_s, token) => token === 'valid') }))
import { registerCsrfProtection } from '../../src/http/middleware/csrf.js'

async function probe(url: string, headers: Record<string, string>, method: 'POST' | 'DELETE' = 'POST') {
  const app = Fastify()
  await app.register(cookie)
  registerCsrfProtection(app)
  app.setErrorHandler((error: unknown, _req, reply) => {
    const e = error as { statusCode?: number; code?: string }
    reply.code(403).send({ code: e.code })
  })
  app.route({ method, url: url.split('?')[0], handler: () => ({ ok: true }) })
  try { return await app.inject({ method, url, headers }) } finally { await app.close() }
}

describe('CSRF request boundaries', () => {
  it('rejects a foreign-origin login even without a session', async () => {
    const res = await probe('/api/v1/auth/login', { origin: 'https://foreign.example' })
    expect(res.json().code).toBe('CSRF_BLOCKED')
  })
  it('allows a same-origin public form with query parameters and a dashboard cookie', async () => {
    const res = await probe('/api/v1/submissions?source=site', { origin: 'https://site.example', cookie: 'tm_session=session' })
    expect(res.statusCode).toBe(200)
  })
  it('does not exempt other methods on the public form path', async () => {
    const res = await probe('/api/v1/submissions', { origin: 'https://site.example', cookie: 'tm_session=session' }, 'DELETE')
    expect(res.json().code).toBe('CSRF_TOKEN_REQUIRED')
  })
  it('requires a matching token for dashboard changes', async () => {
    const res = await probe('/api/v1/content', { origin: 'https://site.example', cookie: 'tm_session=session', 'x-csrf-token': 'wrong' })
    expect(res.json().code).toBe('CSRF_TOKEN_INVALID')
    expect((await probe('/api/v1/content', { cookie: 'tm_session=session', 'x-csrf-token': 'valid' })).statusCode).toBe(200)
  })
  it('allows capability-authenticated uploads but still checks their origin', async () => {
    expect((await probe('/api/v1/submissions/one/attachments', { origin: 'https://site.example', cookie: 'tm_session=session' })).statusCode).toBe(200)
    expect((await probe('/api/v1/submissions/one/attachments', { origin: 'https://foreign.example' })).statusCode).toBe(403)
  })
})
