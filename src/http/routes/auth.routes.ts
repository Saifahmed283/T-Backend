import type { FastifyInstance } from 'fastify'
import { config } from '../../config/config.js'
import { changePassword, destroySession, getCsrfToken, loginWithPassword } from '../../modules/auth/auth.service.js'
import { requestPasswordReset, resetPassword } from '../../modules/auth/password-reset.service.js'
import { clearSessionCookie, sessionToken, setSessionCookie } from '../helpers/session-cookie.js'
import { principalOf, requireAuth } from '../middleware/requireAuth.js'
import { verifyTurnstileToken, validateTurnstileResult, getClientIp } from '../../lib/turnstile.js'
import { sendError } from '../helpers/error-envelope.js'
import { changePasswordSchema, forgotPasswordSchema, loginSchema, resetPasswordSchema } from '../schemas/auth.schemas.js'

export async function registerAuthRoutes(app: FastifyInstance) {
  // A tight, login-specific ceiling on top of the global limiter so credential
  // stuffing from a single IP cannot consume the shared bucket.
  app.post('/api/v1/auth/login', { config: { rateLimit: { max: config.LOGIN_RATE_LIMIT_MAX, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const body = loginSchema.parse(request.body)
    const { email, password, cfTurnstileResponse } = body as { email: string; password: string; cfTurnstileResponse?: string }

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
      if (!validateTurnstileResult(result, 'login', allowedHostnames)) {
        return sendError(reply, 403, request.id, 'TURNSTILE_INVALID', 'Invalid Turnstile token')
      }
    }

    const principal = await loginWithPassword(email, password)
    setSessionCookie(request, reply, principal.token, principal.expiresAt)
    return reply.header('Cache-Control', 'no-store').send({
      user: principal.user,
      workspace: principal.workspace,
      role: principal.role,
      csrfToken: principal.csrfToken,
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
    return reply.header('Cache-Control', 'no-store').send({
      user: { id: principal.userId, name: principal.name, email: principal.email },
      workspace: { id: principal.workspaceId, slug: principal.workspaceSlug },
      role: principal.role,
      csrfToken: await getCsrfToken(sessionToken(request)!),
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
        if (!validateTurnstileResult(result, 'forgot_password', allowedHostnames)) {
          return sendError(reply, 403, request.id, 'TURNSTILE_INVALID', 'Invalid Turnstile token')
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
        if (!validateTurnstileResult(result, 'reset_password', allowedHostnames)) {
          return sendError(reply, 403, request.id, 'TURNSTILE_INVALID', 'Invalid Turnstile token')
        }
      }

      await resetPassword(token, newPassword, request.log)
      return reply.send({ ok: true })
    },
  )
}
