import { config } from '../config/config.js'
import type { FastifyRequest } from 'fastify'

export interface TurnstileVerifyResult {
  success: boolean
  challenge_ts?: string
  hostname?: string
  'error-codes'?: string[]
  action?: string
  cdata?: string
}

/**
 * Verifies a Turnstile token with Cloudflare's siteverify endpoint.
 * Returns the parsed result or throws on network/timeout errors.
 */
export async function verifyTurnstileToken(
  token: string,
  clientIp: string,
  expectedAction: string,
): Promise<TurnstileVerifyResult> {
  const secret = config.TURNSTILE_SECRET
  const allowedHostnames = new Set(config.TURNSTILE_HOSTNAMES)

  if (!secret) {
    throw new Error('TURNSTILE_SECRET not configured')
  }
  if (!token || token.length > 2048) {
    throw new Error('Invalid token')
  }
  if (allowedHostnames.size === 0) {
    throw new Error('TURNSTILE_HOSTNAMES not configured')
  }

  const params = new URLSearchParams()
  params.set('secret', secret)
  params.set('response', token)
  params.set('remoteip', clientIp)

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 10_000)

  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
      signal: controller.signal,
    })

    clearTimeout(timeoutId)

    if (!response.ok) {
      throw new Error(`siteverify HTTP ${response.status}`)
    }

    return (await response.json()) as TurnstileVerifyResult
  } catch (err) {
    clearTimeout(timeoutId)
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('siteverify timeout')
    }
    throw new Error('siteverify network error')
  }
}

/**
 * Validates a Turnstile result against expected action and hostname.
 * Returns true if valid, false otherwise.
 */
export function validateTurnstileResult(
  result: TurnstileVerifyResult,
  expectedAction: string,
  allowedHostnames: Set<string>,
): boolean {
  if (!result.success) return false
  if (result.action !== expectedAction) return false
  if (!result.hostname || !allowedHostnames.has(result.hostname)) return false
  return true
}

/**
 * Extracts the client IP from the request, respecting TRUST_PROXY.
 */
export function getClientIp(request: FastifyRequest): string {
  if (config.TRUST_PROXY) {
    const forwarded = request.headers['x-forwarded-for']
    if (forwarded) {
      return Array.isArray(forwarded) ? forwarded[0] : forwarded.split(',')[0].trim()
    }
    const realIp = request.headers['x-real-ip']
    if (realIp) return Array.isArray(realIp) ? realIp[0] : realIp
  }
  return request.ip
}