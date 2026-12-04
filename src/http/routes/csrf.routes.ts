import type { FastifyInstance } from 'fastify'
import { getCsrfToken } from '../../modules/auth/auth.service.js'
import { requireAuth } from '../middleware/requireAuth.js'
import { sessionToken } from '../helpers/session-cookie.js'
import { sendError } from '../helpers/error-envelope.js'

export async function registerCsrfRoutes(app: FastifyInstance) {
  // Returns the CSRF token for the current session. The frontend fetches this
  // on app initialization and injects it into a <meta name="csrf-token"> tag.
  app.get('/api/v1/csrf-token', { preHandler: requireAuth }, async (request, reply) => {
    const token = sessionToken(request)
    if (!token) return sendError(reply, 401, request.id, 'UNAUTHENTICATED', 'Authentication required')
    const csrfToken = await getCsrfToken(token)
    if (!csrfToken) return sendError(reply, 500, request.id, 'CSRF_TOKEN_MISSING', 'CSRF token not found for session')
    return reply.header('Cache-Control', 'no-store').send({ csrfToken })
  })
}
