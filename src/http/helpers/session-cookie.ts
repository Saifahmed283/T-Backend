import type { FastifyReply, FastifyRequest } from 'fastify'
import { config } from '../../config/config.js'

// The __Host- prefix is a browser-enforced guarantee (Secure, Path=/, no
// Domain) and is only valid on a Secure cookie. Production serves the API over
// https, so it gets the hardened name. Local development runs over plain http,
// where browsers reject a __Host- cookie without Secure — the session would be
// silently dropped and every sign-in would appear to succeed then bounce back
// to the login page. Use the unprefixed name whenever the cookie is not Secure.
export const SESSION_COOKIE = config.isProduction ? '__Host-tm_session' : 'tm_session'

/** The name used for a plain-http (loopback or preview) request. */
export const INSECURE_SESSION_COOKIE = 'tm_session'

/**
 * A request is only allowed to carry a Secure, `__Host-` cookie when it really
 * arrived over TLS. `request.protocol` already reflects X-Forwarded-Proto when
 * TRUST_PROXY is enabled; the explicit header check covers proxies that only
 * forward the header.
 */
export function isSecureRequest(request: FastifyRequest): boolean {
  return (
    request.protocol === 'https' ||
    request.headers['x-forwarded-proto'] === 'https'
  )
}

/**
 * Decide the cookie name per request rather than per build.
 *
 * The same deployment is opened at https://askterramorph.com in production and
 * at http://localhost:8443 for local work. A Secure `__Host-` cookie set over
 * plain http is dropped by the browser, which made local sign-in look like an
 * endless refresh. Choosing the name from the actual protocol keeps the hardened
 * cookie on TLS and a usable one on loopback, without weakening production.
 */
export function sessionCookieName(request: FastifyRequest): string {
  return isSecureRequest(request) ? SESSION_COOKIE : INSECURE_SESSION_COOKIE
}

/** Return the session token from whichever cookie name this request may carry. */
export function sessionToken(request: FastifyRequest): string | undefined {
  return (
    request.cookies[SESSION_COOKIE] ??
    request.cookies[INSECURE_SESSION_COOKIE]
  )
}

// The frontend (askterramorph.com) and API (…hostingersite.com) are separate
// sites, so the session cookie must be SameSite=None; Secure to travel on
// cross-site requests. SameSite=None is only valid with Secure, hence the
// production-only 'none' default. CSRF is handled by the Origin check in
// http/middleware/csrf.ts, which SameSite=None no longer provides.
// The __Host- prefix requires Secure, Path=/, and no Domain attribute.
export function setSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
  token: string,
  expiresAt: Date,
): void {
  const secure = isSecureRequest(request)
  reply.setCookie(sessionCookieName(request), token, {
    path: '/',
    httpOnly: true,
    sameSite: secure ? config.COOKIE_SAMESITE : 'lax',
    secure,
    expires: expiresAt,
  })
}

export function clearSessionCookie(
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const secure = isSecureRequest(request)
  reply.clearCookie(sessionCookieName(request), {
    path: '/',
    httpOnly: true,
    sameSite: secure ? config.COOKIE_SAMESITE : 'lax',
    secure,
  })
}
