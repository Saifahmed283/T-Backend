import type { FastifyInstance, FastifyRequest } from 'fastify'

import { config } from '../../config/config.js'
import { AppError } from '../../modules/errors.js'
import { publishRealtime, realtimeHub } from '../../realtime/hub.js'
import { signalFor } from '../../realtime/route-feeds.js'
import { requireAuth } from '../middleware/requireAuth.js'

/**
 * WebSocket endpoint + the write hook that feeds it.
 *
 * Clients do not send commands over the socket. They keep using the normal
 * HTTP API (with its validation, auth, CSRF and error handling) and the socket
 * only tells them *what changed* so they can re-read it. That keeps one source
 * of truth for writes while still giving every tab a live view.
 */
export async function registerRealtime(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/v1/realtime',
    {
      websocket: true,
      // The socket is authenticated and stateful, and a busy session reconnects
      // through this route. Letting the general HTTP bucket reject the upgrade
      // silently kills live updates for the rest of the window.
      config: { rateLimit: false },
      preValidation: async (request: FastifyRequest) => {
        await requireAuth(request)

        // The session cookie is SameSite=None in production, so any site could
        // otherwise open a socket with a victim's cookie. Browser clients send
        // an Origin handshake header; reject anything we do not trust.
        const origin = request.headers.origin
        if (origin && !config.CORS_ORIGINS.includes(origin)) {
          throw new AppError(403, 'Cross-site socket blocked', 'CSRF_BLOCKED')
        }
      },
    },
    (socket, request) => {
      realtimeHub.addClient({
        socket,
        workspaceId: request.principal?.workspaceId,
        workspaceSlug: request.principal?.workspaceSlug,
        userId: request.principal?.userId,
      })
    },
  )

  // One hook for every write, including routes added later. The broadcast is
  // best-effort and runs after the response has been sent.
  app.addHook('onResponse', async (request, reply) => {
    if (reply.statusCode < 200 || reply.statusCode >= 300) return
    if (request.method === 'GET' || request.method === 'HEAD') {
      // One exception: verifying a data request is a state-changing GET.
      if (request.routeOptions.url !== '/api/v1/data-requests/verify') return
    }

    const route = request.routeOptions.url ?? ''
    const signal = signalFor(request.method, route)
    if (!signal) return

    const principal = request.principal
    const sessionOnly =
      signal.feeds.length === 1 && signal.feeds[0] === 'session'

    try {
      publishRealtime({
        action: signal.action,
        feeds: signal.feeds,
        ...(principal
          ? {
              workspaceId: principal.workspaceId,
              workspaceSlug: principal.workspaceSlug,
              ...(sessionOnly ? { userId: principal.userId } : {}),
            }
          : sessionOnly
            ? {}
            : { workspaceSlug: config.PUBLIC_WORKSPACE_SLUG }),
      })
    } catch {
      /* A failed broadcast must never affect a completed write. */
    }
  })
}
