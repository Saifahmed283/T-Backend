import type { FastifyReply } from 'fastify'

/**
 * Standard error envelope for all API responses.
 *
 * Shape: { error: { code, message, requestId, details? } }
 *
 * - `code`: machine-readable error code (e.g., 'VALIDATION_ERROR', 'UNAUTHENTICATED')
 * - `message`: human-readable description
 * - `requestId`: Fastify's per-request ID for support traceability
 * - `details`: optional structured details (e.g., Zod field errors)
 */
export function errorEnvelope(
  requestId: string,
  code: string,
  message: string,
  details?: unknown,
): { error: { code: string; message: string; requestId: string; details?: unknown } } {
  return { error: { code, message, requestId, ...(details === undefined ? {} : { details }) } }
}

/**
 * Send a standard error response with the correct status code.
 * Use this instead of manually constructing `{ error: { code, message } }`.
 */
export function sendError(
  reply: FastifyReply,
  statusCode: number,
  requestId: string,
  code: string,
  message: string,
  details?: unknown,
): FastifyReply {
  return reply.status(statusCode).send(errorEnvelope(requestId, code, message, details))
}

/**
 * Common error helpers for frequent cases.
 */
export const commonErrors = {
  unauthenticated: (requestId: string) => errorEnvelope(requestId, 'UNAUTHENTICATED', 'Authentication required'),
  forbidden: (requestId: string, message = 'You do not have access to this resource') =>
    errorEnvelope(requestId, 'FORBIDDEN', message),
  notFound: (requestId: string, message = 'Resource not found') =>
    errorEnvelope(requestId, 'NOT_FOUND', message),
  validationError: (requestId: string, details: unknown) =>
    errorEnvelope(requestId, 'VALIDATION_ERROR', 'Invalid request', details),
  turnstileError: (requestId: string) => errorEnvelope(requestId, 'TURNSTILE_ERROR', 'Turnstile verification failed'),
  turnstileInvalid: (requestId: string) => errorEnvelope(requestId, 'TURNSTILE_INVALID', 'Invalid Turnstile token'),
  csrfTokenRequired: (requestId: string) => errorEnvelope(requestId, 'CSRF_TOKEN_REQUIRED', 'CSRF token required'),
  csrfTokenInvalid: (requestId: string) => errorEnvelope(requestId, 'CSRF_TOKEN_INVALID', 'Invalid CSRF token'),
  internalError: (requestId: string) => errorEnvelope(requestId, 'INTERNAL_ERROR', 'An unexpected error occurred'),
}