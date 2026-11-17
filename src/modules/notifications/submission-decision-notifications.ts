import type { SubmissionKind, SubmissionStatus } from '../../http/schemas/submission.schemas.js'
import { sendEmail, type EmailLogger } from '../email/email.service.js'

export type SubmissionDecisionNotification = {
  id: string
  kind: SubmissionKind
  email?: string | null
  name?: string | null
  locale: 'en' | 'ar'
  status: SubmissionStatus
  decisionNote?: string | null
  rejectionReason?: string | null
  reviewedAt: string
}

const KIND_LABELS: Record<SubmissionKind, { en: string; ar: string }> = {
  CONTACT: { en: 'contact message', ar: 'رسالة تواصل' },
  EXPERT_REGISTRATION: { en: 'expert registration', ar: 'تسجيل خبير' },
  SEAT_RESERVATION: { en: 'seat reservation', ar: 'حجز مقعد' },
  TENDER_INTEREST: { en: 'tender interest', ar: 'اهتمام بمناقصة' },
  TEAM_PROPOSAL: { en: 'team proposal', ar: 'اقتراح فريق' },
  JOB_APPLICATION: { en: 'job application', ar: 'طلب وظيفة' },
  PUBLICATION_REQUEST: { en: 'publication request', ar: 'طلب منشور' },
  NEWSLETTER: { en: 'newsletter sign-up', ar: 'اشتراك في النشرة' },
  CONTRIBUTION: { en: 'contribution', ar: 'مساهمة' },
  MORPHE_LEAD: { en: 'Morphe intake', ar: 'طلب مورفي' },
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function template(input: SubmissionDecisionNotification) {
  const ar = input.locale === 'ar'
  const approved = input.status === 'APPROVED'
  const kind = KIND_LABELS[input.kind][input.locale]
  const name = input.name?.trim() || (ar ? 'عزيزي صاحب الطلب' : 'Hello')
  const subject = approved
    ? ar
      ? `تمت الموافقة على طلبك — تيرامورف`
      : `Your submission was approved — TerraMorph`
    : ar
      ? `تحديث بخصوص طلبك — تيرامورف`
      : `An update on your submission — TerraMorph`
  const lead = approved
    ? ar
      ? `يسعدنا إبلاغك بأنهتم الموافقة على ${kind} المقدم منك.`
      : `We are pleased to let you know that your ${kind} has been approved.`
    : ar
      ? `شكراً لتقديمك ${kind}. بعد المراجعة، لم نتمكن من المضي قدماً في هذه المرة.`
      : `Thank you for submitting your ${kind}. After review, we are unable to move forward this time.`
  const reason = approved ? input.decisionNote : input.rejectionReason
  const reasonBlock = reason
    ? ar
      ? `ملاحظات المراجع:\n${reason}`
      : `Reviewer note:\n${reason}`
    : ar
      ? `إذا كانت لديك أسئلة، يمكنك الرد على هذه الرسالة.`
      : `If you have any questions, you can reply to this message.`
  const footer = ar
    ? 'تيرامورف للاستشارات · القاهرة، مصر · نفع للخير'
    : 'TerraMorph Advisory LLC · New Cairo, Egypt · Leverage for Good'
  const text = [name, '', lead, '', reasonBlock, '', `${ar ? 'المرجع' : 'Reference'}: ${input.id}`, '', footer].join('\n')
  const html = [
    `<!doctype html><html lang="${input.locale}" dir="${ar ? 'rtl' : 'ltr'}">`,
    `<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>`,
    `<body style="font-family:'Jost',system-ui,sans-serif;background:#fbf8f1;color:#132b45;margin:0;padding:24px">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:1px solid #d9d4c7;border-top:4px solid #76602c">`,
    `<tr><td style="padding:28px 32px">`,
    `<h1 style="font-family:'Cormorant Garamond',serif;font-size:22px;margin:0 0 16px;color:#132b45">${escapeHtml(subject)}</h1>`,
    `<p style="font-size:14px;line-height:1.6;margin:0 0 14px">${escapeHtml(name)}</p>`,
    `<p style="font-size:14px;line-height:1.6;margin:0 0 18px">${escapeHtml(lead)}</p>`,
    `<p style="font-size:13px;line-height:1.6;margin:0 0 18px;white-space:pre-wrap;color:#5e6772">${escapeHtml(reasonBlock)}</p>`,
    `<p style="font-size:12px;line-height:1.6;color:#5e6772;margin:0">${escapeHtml(ar ? 'المرجع' : 'Reference')}: <strong>${escapeHtml(input.id)}</strong></p>`,
    `<p style="font-size:12px;line-height:1.6;color:#5e6772;margin:24px 0 0">${escapeHtml(footer)}</p>`,
    `</td></tr></table></td></tr></table></body></html>`,
  ].join('')
  return { subject, text, html }
}

/**
 * Acceptance and rejection notices. Best-effort like every transactional mail:
 * an SMTP outage must never roll back a decision that is already written.
 */
export async function notifySubmissionDecision(
  submission: SubmissionDecisionNotification,
  logger?: EmailLogger,
): Promise<void> {
  if (!submission.email) return
  const message = template(submission)
  await sendEmail(
    {
      to: submission.email,
      subject: message.subject,
      text: message.text,
      html: message.html,
      kind: submission.status === 'APPROVED' ? 'submission.approved' : 'submission.rejected',
    },
    logger,
  )
}
