/**
 * The vocabulary shared by the WebSocket broadcaster and its consumers.
 *
 * A "feed" is a slice of dashboard data. Clients subscribe to the single
 * socket and decide which of their own loaders to re-run when an event arrives.
 * Keeping this list small and explicit stops a write in one area from causing a
 * refresh storm everywhere else.
 */
export const REALTIME_FEEDS = [
  'content', // individual records, lists and the editor
  'counts', // KPI cards / collection totals
  'workflow', // kanban board
  'activity', // activity feed
  'assets', // media library
  'settings', // public site settings
  'submissions', // contact / lead inbox
  'dataRequests', // data subject requests
  'members', // users & roles
  'session', // auth state changed — re-check the session
  'morphe', // chatbot session state
  'terms', // terms acceptance records
  'marketing', // newsletter subscribers
] as const

export type RealtimeFeed = (typeof REALTIME_FEEDS)[number]

/** An event as it exists on the wire (and in Redis between API instances). */
export type RealtimeEvent = {
  id: string
  at: string
  action: string
  feeds: RealtimeFeed[]
  /** Restrict the event to one workspace. Absent means every workspace. */
  workspaceId?: string
  /** Used for public writes that have no authenticated principal. */
  workspaceSlug?: string
  /** Restrict a session event to one user. */
  userId?: string
}

export type RealtimePublishInput = Omit<RealtimeEvent, 'id' | 'at'>

/** Envelope Redis carries so an instance can ignore its own publications. */
export type RealtimeEnvelope = {
  origin: string
  event: RealtimeEvent
}

export type RealtimeMessage =
  | {
      type: 'hello'
      at: string
      instance: string
      feeds: readonly RealtimeFeed[]
    }
  | { type: 'event'; event: RealtimeEvent }
  | { type: 'pong'; at: string }
