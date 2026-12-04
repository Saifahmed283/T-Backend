import type { FastifyInstance } from 'fastify'
import { config } from '../../config/config.js'
import { AppError } from '../../modules/errors.js'
import { verifyCsrfToken } from '../../modules/auth/auth.service.js'
import { sessionToken } from '../helpers/session-cookie.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Public endpoints that are exempt from CSRF protection.
 * These are intentionally unauthenticated and establish sessions/tokens.
 */
const PUBLIC_EXEMPT_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/password/forgot',
  '/api/v1/auth/password/reset',
  '/api/v1/submissions', // Public submission endpoint
  '/api/v1/submissions/', // With trailing slash for attachments
  '/api/v1/data-requests', // Public data request creation
  '/api/v1/marketing-consent', // Public marketing consent
  '/api/v1/terms-acceptance', // Public terms acceptance
  '/api/v1/morphe/chat',
])

/**
 * Check if a request path should be exempt from CSRF protection.
 * Matches exact paths and paths with trailing slashes.
 */
function isPublicExempt(path: string): boolean {
  if (PUBLIC_EXEMPT_PATHS.has(path)) return true
  // Also check without trailing slash
  if (path.endsWith('/') && PUBLIC_EXEMPT_PATHS.has(path.slice(0, -1))) return true
  return false
}

/**
 * CSRF defence for a cross-site cookie API.
 *
 * Two layers of protection:
 * 1. Authenticated requests (with session cookie): require X-CSRF-Token header
 *    matching the session's CSRF token (double-submit pattern).
 * 2. Unauthenticated requests (public endpoints): require Origin/Referer to match
 *    configured frontend origins.
 *
 * Public exempt endpoints (login, password reset, public submissions) bypass
 * CSRF entirely since they establish sessions or are intentionally public.
 *
 * Non-browser clients (server-to-server, curl, tests) without a session cookie
 * fall back to Origin/Referer validation; those without Origin/Referer are
 * allowed through since they cannot be tricked into carrying a victim's cookie.
 */
export function registerCsrfProtection(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return

    // Every browser write, including login, must originate from our frontend.
    const origin = request.headers.origin
    const referer = request.headers.referer
    if (origin || referer) {
      let source = origin
      if (!source && referer) {
        try { source = new URL(referer).origin } catch { source = undefined }
      }
      if (!source || !config.CORS_ORIGINS.includes(source)) {
        throw new AppError(403, 'Cross-site request blocked', 'CSRF_BLOCKED')
      }
    }

    const path = request.url.split('?')[0].replace(/\/+$/, '')
    // Public POSTs use their own verification/capability. A logged-in visitor
    // can still use these forms; other methods keep session CSRF protection.
    if (request.method === 'POST' && (isPublicExempt(path) ||
        /^\/api\/v1\/submissions\/[^/]+\/attachments$/.test(path))) return

    const session = sessionToken(request)

    if (session) {
      // Authenticated request: require and validate X-CSRF-Token header
      const providedToken = request.headers['x-csrf-token']
      if (!providedToken || Array.isArray(providedToken)) {
        throw new AppError(403, 'CSRF token required', 'CSRF_TOKEN_REQUIRED')
      }
      const valid = await verifyCsrfToken(session, providedToken)
      if (!valid) {
        throw new AppError(403, 'Invalid CSRF token', 'CSRF_TOKEN_INVALID')
      }
      return
    }

  })
}
