import { createHmac, timingSafeEqual } from 'node:crypto'
import { config } from '../../config/config.js'

/* The public form has no session. To stop an arbitrary caller attaching files
   to someone else's submission, creation returns a short-lived capability token
   bound to that submission id. It is stateless: no extra table, no cleanup job. */

const TTL_MS = 60 * 60 * 1000

function signature(submissionId: string, expires: number): string {
  return createHmac('sha256', config.SESSION_SECRET)
    .update(`submission-upload:${submissionId}:${expires}`)
    .digest('hex')
}

export function createUploadToken(submissionId: string): string {
  const expires = Date.now() + TTL_MS
  return `${expires}.${signature(submissionId, expires)}`
}

export function verifyUploadToken(submissionId: string, token: string): boolean {
  const [rawExpires, supplied] = token.split('.')
  if (!rawExpires || !supplied) return false
  const expires = Number(rawExpires)
  if (!Number.isSafeInteger(expires) || expires < Date.now()) return false
  const expected = signature(submissionId, expires)
  const a = Buffer.from(supplied)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
