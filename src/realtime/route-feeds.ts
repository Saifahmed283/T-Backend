import type { RealtimeFeed } from './types.js'

/**
 * Which parts of the dashboard a successful write changes.
 *
 * This lives in one table so a new endpoint cannot silently forget to notify
 * clients, and so the mapping can be unit-tested without a server. Keys are
 * Fastify route patterns (method + registered path), not concrete URLs.
 */
export type RouteSignal = {
  feeds: RealtimeFeed[]
  action: string
}

const CONTENT_FEEDS: RealtimeFeed[] = ['content', 'counts', 'workflow', 'activity']

export const ROUTE_SIGNALS: Record<string, RouteSignal> = {
  /* Content — every write moves the counts, the board and the activity log. */
  'POST /api/v1/content/:collectionId': {
    feeds: CONTENT_FEEDS,
    action: 'content.create',
  },
  'PATCH /api/v1/content/:collectionId/:id': {
    feeds: CONTENT_FEEDS,
    action: 'content.update',
  },
  'POST /api/v1/content/:collectionId/:id/transition': {
    feeds: CONTENT_FEEDS,
    action: 'content.transition',
  },
  'DELETE /api/v1/content/:collectionId/:id': {
    feeds: CONTENT_FEEDS,
    action: 'content.delete',
  },

  /* Media library */
  'POST /api/v1/assets': { feeds: ['assets', 'activity'], action: 'asset.create' },
  'PATCH /api/v1/assets/:id': { feeds: ['assets'], action: 'asset.update' },
  'DELETE /api/v1/assets/:id': { feeds: ['assets'], action: 'asset.delete' },

  /* Public website settings */
  'PUT /api/v1/settings/site': {
    feeds: ['settings', 'activity'],
    action: 'settings.update',
  },

  /* Members and roles. Role/suspend/delete invalidate auth as well. */
  'PATCH /api/v1/members/:userId': {
    feeds: ['members', 'activity', 'session'],
    action: 'member.update',
  },
  'POST /api/v1/members/:userId/suspend': {
    feeds: ['members', 'activity', 'session'],
    action: 'member.suspend',
  },
  'POST /api/v1/members/:userId/resume': {
    feeds: ['members', 'activity'],
    action: 'member.resume',
  },
  'DELETE /api/v1/members/:userId': {
    feeds: ['members', 'activity', 'session'],
    action: 'member.delete',
  },
  'POST /api/v1/members/invite': {
    feeds: ['members', 'activity'],
    action: 'member.invite',
  },

  /* Auth. These are broadcast to every connection: a password or session
     change must reach other tabs even if they cache an old principal. */
  'POST /api/v1/auth/login': { feeds: ['session'], action: 'session.login' },
  'POST /api/v1/auth/logout': { feeds: ['session'], action: 'session.logout' },
  'POST /api/v1/auth/password': {
    feeds: ['session'],
    action: 'session.password_changed',
  },
  'POST /api/v1/auth/password/forgot': {
    feeds: ['session'],
    action: 'session.password_reset_requested',
  },
  'POST /api/v1/auth/password/reset': {
    feeds: ['session'],
    action: 'session.password_reset',
  },

  /* Inbox */
  'POST /api/v1/submissions': {
    feeds: ['submissions'],
    action: 'submission.create',
  },
  'PATCH /api/v1/submissions/:id/status': {
    feeds: ['submissions'],
    action: 'submission.status',
  },
  'POST /api/v1/submissions/:id/attachments': {
    feeds: ['submissions'],
    action: 'submission.attachment',
  },
  'DELETE /api/v1/submissions/:id': {
    feeds: ['submissions'],
    action: 'submission.delete',
  },

  /* Data requests — verify is a state-changing GET, so it is listed too. */
  'POST /api/v1/data-requests': {
    feeds: ['dataRequests'],
    action: 'dataRequest.create',
  },
  'GET /api/v1/data-requests/verify': {
    feeds: ['dataRequests'],
    action: 'dataRequest.verify',
  },
  'PATCH /api/v1/data-requests/:id': {
    feeds: ['dataRequests'],
    action: 'dataRequest.update',
  },
  'DELETE /api/v1/data-requests/:id': {
    feeds: ['dataRequests'],
    action: 'dataRequest.delete',
  },

  /* Public-site forms */
  'POST /api/v1/terms-acceptance': { feeds: ['terms'], action: 'terms.record' },
  'POST /api/v1/marketing-consent': {
    feeds: ['marketing'],
    action: 'marketing.subscribe',
  },
  'POST /api/v1/marketing-consent/unsubscribe': {
    feeds: ['marketing'],
    action: 'marketing.unsubscribe',
  },

  /* Chatbot session state */
  'POST /api/v1/morphe/chat': { feeds: ['morphe'], action: 'morphe.chat' },
  'POST /api/v1/morphe-ai/chat': { feeds: ['morphe'], action: 'morphe.chat' },
  'POST /api/v1/morphe-ai/chat/stream': {
    feeds: ['morphe'],
    action: 'morphe.stream',
  },
  'POST /api/v1/morphe-ai/upload': {
    feeds: ['morphe'],
    action: 'morphe.upload',
  },
  'DELETE /api/v1/morphe-ai/session/:id': {
    feeds: ['morphe'],
    action: 'morphe.session_delete',
  },
}

export function signalFor(method: string, route: string): RouteSignal | null {
  return ROUTE_SIGNALS[`${method.toUpperCase()} ${route}`] ?? null
}
