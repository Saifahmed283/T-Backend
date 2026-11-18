import { config, emailReplyToFor, emailSenderFor } from '../../config/config.js'
import nodemailer from 'nodemailer'
import type { Transporter } from 'nodemailer'

/** The small slice of Fastify's logger the mailer needs. */
export type EmailLogger = {
  info: (context: Record<string, unknown>, message?: string) => void
  warn: (context: Record<string, unknown>, message?: string) => void
  error: (context: Record<string, unknown>, message?: string) => void
}

export type EmailMessage = {
  to: string
  subject: string
  text: string
  /** Optional HTML body. If omitted, text is used as-is. */
  html?: string
  /** Optional tag used in logs, e.g. 'submission.receipt'. */
  kind?: string
  /** Optional List-Unsubscribe header value(s) for marketing emails. */
  listUnsubscribe?: string | string[]
}

export type SendEmailResult = {
  sent: boolean
  reason?: 'disabled' | 'missing_recipient' | 'provider_error'
}

// The `memory` provider exists so the integration suite can assert on outbound
// mail without a network. It is rejected in production (see config.ts).
const outbox: EmailMessage[] = []

export function getEmailOutbox(): EmailMessage[] {
  return outbox.map((message) => ({ ...message }))
}

export function clearEmailOutbox(): void {
  outbox.length = 0
}

/** Lazily created SMTP transporter; reused across sends for connection pooling. */
let smtpTransport: Transporter | undefined

function getSmtpTransport(): Transporter | undefined {
  if (smtpTransport) return smtpTransport
  if (!config.SMTP_HOST || !config.SMTP_USER || !config.SMTP_PASS) return undefined
  smtpTransport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: {
      user: config.SMTP_USER,
      pass: config.SMTP_PASS,
    },
  })
  return smtpTransport
}

/**
 * Send one transactional email.
 *
 * Never throws: a failure to send must not fail the request that triggered it
 * (a submission is still recorded, a password can still be changed after the
 * user follows a link). Every outcome is logged so a missing provider is visible
 * in operations rather than silent.
 */
export async function sendEmail(message: EmailMessage, logger?: EmailLogger): Promise<SendEmailResult> {
  if (!message.to) {
    logger?.warn({ event: 'email.skipped', reason: 'missing_recipient', kind: message.kind }, 'email skipped: no recipient')
    return { sent: false, reason: 'missing_recipient' }
  }

  if (!config.EMAIL_ENABLED) {
    logger?.info(
      { event: 'email.skipped', reason: 'disabled', to: message.to, subject: message.subject, kind: message.kind },
      'email disabled; message not sent',
    )
    return { sent: false, reason: 'disabled' }
  }

  try {
    switch (config.EMAIL_PROVIDER) {
      case 'memory': {
        outbox.push({ ...message })
        break
      }
      case 'log': {
        logger?.info(
          {
            event: 'email.sent',
            provider: 'log',
            to: message.to,
            subject: message.subject,
            kind: message.kind,
            text: message.text,
            listUnsubscribe: message.listUnsubscribe,
          },
          'email rendered to log',
        )
        break
      }
      case 'resend': {
        await sendViaResend(message, logger)
        break
      }
      case 'smtp': {
        await sendViaSmtp(message, logger)
        break
      }
    }
    if (config.EMAIL_PROVIDER !== 'log') {
      logger?.info(
        { event: 'email.sent', provider: config.EMAIL_PROVIDER, to: message.to, subject: message.subject, kind: message.kind },
        'email sent',
      )
    }
    return { sent: true }
  } catch (error) {
    logger?.error(
      {
        event: 'email.failed',
        provider: config.EMAIL_PROVIDER,
        to: message.to,
        subject: message.subject,
        kind: message.kind,
        err: error instanceof Error ? error.message : String(error),
      },
      'email delivery failed',
    )
    return { sent: false, reason: 'provider_error' }
  }
}

/* Resend over plain HTTPS fetch — no SDK dependency. Never throws; failures
   surface as `provider_error` so a mail outage never breaks the caller. */
async function sendViaResend(message: EmailMessage, logger?: EmailLogger): Promise<void> {
  const apiKey = config.RESEND_API_KEY
  if (!apiKey) {
    logger?.warn(
      { event: 'email.skipped', reason: 'missing_key', to: message.to, kind: message.kind },
      'resend configured but RESEND_API_KEY is unset',
    )
    return
  }

  const body = {
    from: config.EMAIL_FROM,
    to: message.to,
    subject: message.subject,
    ...(message.text ? { text: message.text } : {}),
    ...(message.html ? { html: message.html } : {}),
    ...(message.listUnsubscribe ? { headers: { 'List-Unsubscribe': message.listUnsubscribe } } : {}),
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`resend HTTP ${response.status}: ${text.slice(0, 500)}`)
  }
}

/* Hostinger SMTP — single verified connection sends from any category address.
   The From address is resolved per email kind via emailSenderFor(); Reply-To via
   emailReplyToFor(). Failures surface as `provider_error` so a mail outage never
   breaks the caller. */
async function sendViaSmtp(message: EmailMessage, logger?: EmailLogger): Promise<void> {
  const transport = getSmtpTransport()
  if (!transport) {
    logger?.warn(
      { event: 'email.skipped', reason: 'missing_key', to: message.to, kind: message.kind },
      'smtp configured but SMTP_HOST/SMTP_USER/SMTP_PASS is unset',
    )
    return
  }

  const from = emailSenderFor(message.kind ?? '')
  const replyTo = emailReplyToFor(message.kind ?? '')

  await transport.sendMail({
    from,
    to: message.to,
    subject: message.subject,
    ...(message.text ? { text: message.text } : {}),
    ...(message.html ? { html: message.html } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(message.listUnsubscribe ? { headers: { 'List-Unsubscribe': message.listUnsubscribe } } : {}),
  })
}