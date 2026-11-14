import { config, emailReplyToFor, emailSenderFor } from '../../config/config.js'
import { sendEmail, type EmailLogger } from '../email/email.service.js'

/**
 * Send an urgent system alert to the owner (NOTIFICATION_URGENT_EMAIL).
 *
 * Used for payment failures, critical system errors, scheduler failures,
 * database outages, and anything that needs the owner's immediate attention.
 *
 * Best-effort: never throws.
 */
export async function sendUrgentAlert(
  title: string,
  details: string,
  logger?: EmailLogger,
): Promise<void> {
  if (!config.NOTIFICATION_URGENT_EMAIL) {
    logger?.warn(
      { event: 'urgent_alert.skipped', reason: 'no_urgent_recipient', title },
      'NOTIFICATION_URGENT_EMAIL is unset; urgent alert not sent',
    )
    return
  }

  const subject = `[URGENT] TerraMorph — ${title}`
  const text = [
    `TerraMorph urgent alert: ${title}`,
    '',
    details,
    '',
    'Please check the dashboard immediately.',
    '',
    `Sent at: ${new Date().toISOString()}`,
  ].join('\n')

  const html = [
    `<!doctype html><html lang="en">`,
    `<head><meta charset="utf-8"><title>${subject}</title></head>`,
    `<body style="font-family:'Jost',system-ui,sans-serif;background:#fbf8f1;color:#132b45;margin:0;padding:24px">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">`,
    `<tr><td align="center">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:1px solid #d9d4c7;border-top:4px solid #8f1f1f">`,
    `<tr><td style="padding:28px 32px">`,
    `<h1 style="font-family:'Cormorant Garamond',serif;font-size:22px;margin:0 0 16px 0;color:#8f1f1f">${subject}</h1>`,
    `<p style="font-size:14px;line-height:1.6;margin:0 0 18px 0">This requires immediate attention.</p>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">`,
    `<tr><td style="font-family:'Courier New',monospace;font-size:12px;line-height:1.8;color:#5e6772">${details.replace(/\n/g, '<br>')}</td></tr>`,
    `</table>`,
    `<p style="font-size:12px;line-height:1.6;color:#5e6772;margin:24px 0 0 0">Sent at: ${new Date().toISOString()}</p>`,
    `</td></tr>`,
    `</table>`,
    `</td></tr>`,
    `</table>`,
    `</body></html>`,
  ].join('')

  await sendEmail(
    {
      to: config.NOTIFICATION_URGENT_EMAIL,
      subject,
      text,
      html,
      kind: 'notification.urgent',
    },
    logger,
  )
}
