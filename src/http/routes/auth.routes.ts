import type { FastifyInstance } from 'fastify'
import { config } from '../../config/config.js'
import { changePassword, destroySession, loginWithPassword } from '../../modules/auth/auth.service.js'
import { requestPasswordReset, resetPassword } from '../../modules/auth/password-reset.service.js'
import { clearSessionCookie, sessionToken, setSessionCookie } from '../helpers/session-cookie.js'
import { principalOf, requireAuth } from '../middleware/requireAuth.js'
import { verifyTurnstileToken, validateTurnstileResult, getClientIp } from '../../lib/turnstile.js'
import { changePasswordSchema, forgotPasswordSchema, loginSchema, resetPasswordSchema } from '../schemas/auth.schemas.js'

export async function registerAuthRoutes(app: FastifyInstance) {
  // A tight, login-specific ceiling on top of the global limiter so credential
  // stuffing from a single IP cannot consume the shared bucket.
  app.post('/api/v1/auth/login', { config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_MAX, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const body = loginSchema.parse(request.body)
    const { email, password, cfTurnstileResponse } = body as { email: string; password: string; cfTurnstileResponse?: string }

    // Verify Turnstile token
    if (!config.isTest) {
      const clientIp = getClientIp(request)
      let result
      try {
        result = await verifyTurnstileToken(cfTurnstileResponse ?? '', clientIp, 'login')
      } catch {
        return reply.status(403).send({ error: { code: 'TURNSTILE_ERROR', message: 'Turnstile verification failed' } })
      }
      const allowedHostnames = new Set(config.TURNSTILE_HOSTNAMES)
      if (!validateTurnstileResult(result, 'login', allowedHostnames)) {
        return reply.status(403).send({ error: { code: 'TURNSTILE_INVALID', message: 'Invalid Turnstile token' } })
      }
    }

    const principal = await loginWithPassword(email, password)
    setSessionCookie(request, reply, principal.token, principal.expiresAt)
    return reply.send({
      user: principal.user,
      workspace: principal.workspace,
      role: principal.role,
      expiresAt: principal.expiresAt.toISOString(),
    })
  })

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const token = sessionToken(request)
    if (token) await destroySession(token)
    clearSessionCookie(request, reply)
    return reply.status(204).send()
  })

  app.get('/api/v1/auth/me', { preHandler: requireAuth }, async (request, reply) => {
    const principal = principalOf(request)
    return reply.send({
      user: { id: principal.userId, name: principal.name, email: principal.email },
      workspace: { id: principal.workspaceId, slug: principal.workspaceSlug },
      role: principal.role,
    })
  })

  app.post('/api/v1/auth/password', { preHandler: requireAuth }, async (request, reply) => {
    const principal = principalOf(request)
    const body = changePasswordSchema.parse(request.body)
    await changePassword(principal.userId, body.currentPassword, body.newPassword)
    clearSessionCookie(request, reply)
    return reply.status(204).send()
  })

  // Always the same 202 for a known and an unknown address. The mail is sent
  // only when the account exists, but that difference is invisible here.
  app.post(
    '/api/v1/auth/password/forgot',
    { config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_MAX, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = forgotPasswordSchema.parse(request.body)
      const { email, cfTurnstileResponse } = body as { email: string; cfTurnstileResponse?: string }

      // Verify Turnstile token
      if (!config.isTest) {
        const clientIp = getClientIp(request)
        let result
        try {
          result = await verifyTurnstileToken(cfTurnstileResponse ?? '', clientIp, 'forgot_password')
        } catch {
          return reply.status(403).send({ error: { code: 'TURNSTILE_ERROR', message: 'Turnstile verification failed' } })
        }
        const allowedHostnames = new Set(config.TURNSTILE_HOSTNAMES)
        if (!validateTurnstileResult(result, 'forgot_password', allowedHostnames)) {
          return reply.status(403).send({ error: { code: 'TURNSTILE_INVALID', message: 'Invalid Turnstile token' } })
        }
      }

      await requestPasswordReset(email, request.log)
      return reply.status(202).send({ ok: true })
    },
  )

  app.post(
    '/api/v1/auth/password/reset',
    { config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_MAX, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const body = resetPasswordSchema.parse(request.body)
      const { token, newPassword, cfTurnstileResponse } = body as { token: string; newPassword: string; cfTurnstileResponse?: string }

      // Verify Turnstile token
      if (!config.isTest) {
        const clientIp = getClientIp(request)
        let result
        try {
          result = await verifyTurnstileToken(cfTurnstileResponse ?? '', clientIp, 'reset_password')
        } catch {
          return reply.status(403).send({ error: { code: 'TURNSTILE_ERROR', message: 'Turnstile verification failed' } })
        }
        const allowedHostnames = new Set(config.TURNSTILE_HOSTNAMES)
        if (!validateTurnstileResult(result, 'reset_password', allowedHostnames)) {
          return reply.status(403).send({ error: { code: 'TURNSTILE_INVALID', message: 'Invalid Turnstile token' } })
        }
      }

      await resetPassword(token, newPassword, request.log)
      return reply.send({ ok: true })
    },
  )
}