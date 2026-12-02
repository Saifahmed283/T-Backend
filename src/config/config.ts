import 'dotenv/config'
import { z } from 'zod'

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((value) => (typeof value === 'boolean' ? value : ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())))

const schema = z.object({
  DATABASE_URL: z.string().startsWith('postgres'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  // One or more browser origins allowed to call the API, comma-separated. The
  // first entry is the canonical origin used in documentation and redirects.
  FRONTEND_ORIGIN: z.string().default('http://localhost:8443'),
  // The workspace whose PUBLISHED content backs the public website. The site's
  // read-only endpoints expose only this tenant's published rows.
  PUBLIC_WORKSPACE_SLUG: z.string().default('terramorph'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24 * 14),
  // Absolute idle timeout: a session unused for this long is rejected even if
  // its absolute expiry has not passed. Defaults to the absolute TTL.
  SESSION_IDLE_HOURS: z.coerce.number().int().positive().optional(),
  // Override the session cookie's SameSite. Defaults to 'none' in production
  // (the API and site live on different origins) and 'lax' everywhere else.
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).optional(),
  // Trust the X-Forwarded-* headers set by the platform's reverse proxy so rate
  // limiting keys on the real client IP, not the proxy's.
  TRUST_PROXY: booleanish.optional(),
  // Rate limits (requests per 15-minute window). Wide open under test so the
  // integration suite's many logins do not exhaust the bucket.
  RATE_LIMIT_MAX: z.coerce.number().int().positive().optional(),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().optional(),
  // In-process scheduled publishing. Every API instance runs the tick; a
  // Postgres advisory lock ensures only one processes a given run, so rolling
  // deployments and multiple instances stay safe. Off under test (the suite
  // calls the job directly), on everywhere else.
  SCHEDULER_ENABLED: booleanish.optional(),
  SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(1_000).default(60_000),
  // Optional shared cache. Leave REDIS_URL unset for a single-instance
  // deployment: the API then uses a bounded in-process store with the same
  // semantics. Public content is cached for PUBLIC_CACHE_TTL_SECONDS, matching
  // the HTTP Cache-Control window on those endpoints.
  REDIS_URL: z.string().url().optional(),
  CACHE_ENABLED: booleanish.optional(),
  PUBLIC_CACHE_TTL_SECONDS: z.coerce.number().int().min(1).max(3_600).default(60),
  // Requests slower than this are logged with method, route, status and
  // duration. Set a little above the p95 you expect from the database region.
  SLOW_REQUEST_MS: z.coerce.number().int().min(50).default(1_000),
  // Outbound email. Disabled by default so local and test runs are silent and
  // a misconfigured deployment cannot accidentally send mail. `log` writes the
  // rendered message to the server log; `memory` keeps it in-process for tests.
  // `smtp` plugs in Hostinger SMTP; `resend` plugs in Resend.
  EMAIL_ENABLED: booleanish.optional(),
  EMAIL_PROVIDER: z.enum(['log', 'memory', 'smtp', 'resend']).default('log'),
  EMAIL_FROM: z.string().min(3).default('TerraMorph <notifications@askterramorph.com>'),
  // Reply-to address used when the SMTP sender differs from the reply target.
  EMAIL_REPLY_TO: z.string().email().optional(),
  // Single Hostinger SMTP connection used for all categories. Any verified
  // mailbox on the domain can authenticate; the From address is selected per
  // category below.
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  // true = SSL/TLS on port 465; false = STARTTLS on port 587.
  SMTP_SECURE: booleanish.optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  // Per-category sender addresses. All must be @askterramorph.com mailboxes
  // verified in Hostinger. Fall back to EMAIL_FROM when unset.
  EMAIL_FROM_SUBMISSIONS: z.string().email().optional(),
  EMAIL_FROM_ADMIN: z.string().email().optional(),
  EMAIL_FROM_AUTH: z.string().email().optional(),
  EMAIL_FROM_FINANCE: z.string().email().optional(),
  EMAIL_FROM_SUPPORT: z.string().email().optional(),
  EMAIL_FROM_COMPLAINTS: z.string().email().optional(),
  EMAIL_FROM_ADVISORY: z.string().email().optional(),
  EMAIL_FROM_INFO: z.string().email().optional(),
  EMAIL_FROM_OWNER: z.string().email().optional(),
  // Catch-all: receives copy of EVERY admin notification (real-time).
  NOTIFICATION_CATCHALL_EMAIL: z.string().email().optional(),
  // Urgent: receives only high-priority alerts (submissions + system).
  NOTIFICATION_URGENT_EMAIL: z.string().email().optional(),
  // Where new public-site submissions are announced. When omitted, admin notices
  // are skipped; receipts to submitters still send.
  ADMIN_NOTIFICATION_EMAIL: z.string().email().optional(),
  // Resend API key. Only consulted when EMAIL_PROVIDER=resend.
  RESEND_API_KEY: z.string().min(20).optional(),
  // Password-reset links are single-use and expire quickly. The token itself is
  // never stored; only an HMAC digest is.
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(1_440).default(30),
  // Seed-only values. prisma/seed.ts reads these from the environment directly
  // and enforces its own rules, so the API must not require them to boot.
  SEED_ADMIN_EMAIL: z.string().email().default('admin@askterramorph.com'),
  SEED_ADMIN_PASSWORD: z.string().min(12, 'SEED_ADMIN_PASSWORD must be at least 12 characters').optional(),
  // Optional distinct password for the non-admin seed accounts. When omitted
  // they fall back to SEED_ADMIN_PASSWORD (dev convenience only).
  SEED_LEAD_PASSWORD: z.string().min(12).optional(),
  // Object storage for uploaded files. `local` writes to the dev disk adapter
  // (never allowed in production); `s3` uses any S3-compatible endpoint. Leave
  // unset for local/dev to get the disk adapter, or set it explicitly to `s3`.
  STORAGE_DRIVER: z.enum(['local', 's3']).optional(),
  // Cloudflare Turnstile bot protection. Required for production.
  TURNSTILE_SECRET: z.string().min(1).optional(),
  TURNSTILE_SITEKEY: z.string().min(1).optional(),
  // Comma-separated list of allowed frontend hostnames for Turnstile validation.
  // Must not include localhost/127.0.0.1 in production.
  TURNSTILE_HOSTNAMES: z.string().optional(),
  // Root folder for the local adapter. Relative paths resolve from cwd.
  LOCAL_STORAGE_DIR: z.string().min(1).default('.data/uploads'),
  S3_ENDPOINT: z.string().url().optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_REGION: z.string().default('auto'),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  // Public base URL objects are served from, e.g. a CDN or bucket public URL.
  S3_PUBLIC_BASE_URL: z.string().url().optional(),
  // MinIO and some S3-compatible services need path-style addressing.
  S3_FORCE_PATH_STYLE: booleanish.optional(),
  // Uploads and deletes are given up after this long so a stalled object store
  // cannot hold a request (and its database connection) open indefinitely.
  S3_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),
})

const parsed = schema.parse(process.env)

if (parsed.NODE_ENV === 'production' && parsed.SESSION_SECRET.startsWith('change-me')) {
  throw new Error('SESSION_SECRET still holds its placeholder value; set a real secret before deploying')
}

// The in-memory provider exists only to make tests deterministic; it would
// silently drop mail in production.
if (parsed.NODE_ENV === 'production' && parsed.EMAIL_ENABLED && parsed.EMAIL_PROVIDER === 'memory') {
  throw new Error('EMAIL_PROVIDER=memory is not available in production')
}

// The disk adapter is a development convenience. A production deployment must
// use S3-compatible storage so files survive restarts and are shared by every
// instance.
if (parsed.NODE_ENV === 'production' && parsed.STORAGE_DRIVER === 'local') {
  throw new Error('STORAGE_DRIVER=local is not available in production; use STORAGE_DRIVER=s3')
}

const isProduction = parsed.NODE_ENV === 'production'
const isTest = parsed.NODE_ENV === 'test'

const declaredOrigins = parsed.FRONTEND_ORIGIN.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

// The same app is reachable at localhost, 127.0.0.1 and [::1]. When one of the
// declared origins is itself a loopback address, accept all three spellings for
// that port so the CSRF and CORS checks do not reject a same-machine request
// just because the browser picked a different loopback name. A deployment that
// declares only public origins is unaffected, even with NODE_ENV=production —
// which is exactly how this app is run locally against the production build.
const loopbackAliases = declaredOrigins.flatMap((origin) => {
  try {
    const url = new URL(origin)
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return []
    const port = url.port ? `:${url.port}` : ''
    return ['localhost', '127.0.0.1', '[::1]'].map(
      (host) => `${url.protocol}//${host}${port}`,
    )
  } catch {
    return []
  }
})

const corsOrigins = [...new Set([...declaredOrigins, ...loopbackAliases])]

export const config = {
  ...parsed,
  SESSION_TTL_MS: parsed.SESSION_TTL_HOURS * 60 * 60 * 1000,
  SESSION_IDLE_MS: (parsed.SESSION_IDLE_HOURS ?? parsed.SESSION_TTL_HOURS) * 60 * 60 * 1000,
  CORS_ORIGINS: corsOrigins,
  COOKIE_SAMESITE: parsed.COOKIE_SAMESITE ?? (isProduction ? 'none' : 'lax'),
  TRUST_PROXY: parsed.TRUST_PROXY ?? isProduction,
  // A signed-in dashboard re-reads several feeds after every live event, so a
  // per-IP ceiling of 100/15 min ran out during ordinary editing and turned
  // saves into 429s. Keep a real ceiling (and the tighter per-route limits on
  // login, submissions and public forms) but leave room for normal use.
  RATE_LIMIT_MAX: parsed.RATE_LIMIT_MAX ?? (isTest ? 1_000_000 : 1_000),
  LOGIN_RATE_LIMIT_MAX: parsed.LOGIN_RATE_LIMIT_MAX ?? (isTest ? 1_000_000 : 10),
  SCHEDULER_ENABLED: parsed.SCHEDULER_ENABLED ?? !isTest,
  SCHEDULER_INTERVAL_MS: parsed.SCHEDULER_INTERVAL_MS,
  // Caching stays off in the integration suite so a read in one test cannot
  // observe a row another test has just changed.
  CACHE_ENABLED: parsed.CACHE_ENABLED ?? !isTest,
  // Email is honest about its capability: disabled unless a provider with
  // usable credentials is configured. `log`/`memory` are transports (no
  // credentials), so an explicit `EMAIL_ENABLED` still gates them — tests set
  // it. `resend` needs `RESEND_API_KEY`; `smtp` needs SMTP_USER + SMTP_PASS.
  // Without credentials email is a no-op, not an error.
  EMAIL_ENABLED:
    parsed.EMAIL_ENABLED ??
    (parsed.EMAIL_PROVIDER === 'resend'
      ? Boolean(parsed.RESEND_API_KEY)
      : parsed.EMAIL_PROVIDER === 'smtp'
        ? Boolean(parsed.SMTP_USER && parsed.SMTP_PASS)
        : false),
  PASSWORD_RESET_TTL_MS: parsed.PASSWORD_RESET_TTL_MINUTES * 60 * 1000,
  isProduction,
  isTest,
  // Local by default in dev/test, S3 in production. Both adapters need to be
  // explicitly usable before the upload route is exposed.
  STORAGE_DRIVER: parsed.STORAGE_DRIVER ?? (isProduction ? 's3' : 'local'),
  STORAGE_ENABLED:
    (parsed.STORAGE_DRIVER ?? (isProduction ? 's3' : 'local')) === 'local' ||
    Boolean(
      parsed.S3_ENDPOINT &&
        parsed.S3_BUCKET &&
        parsed.S3_ACCESS_KEY_ID &&
        parsed.S3_SECRET_ACCESS_KEY,
    ),
  TURNSTILE_SECRET: parsed.TURNSTILE_SECRET,
  TURNSTILE_SITEKEY: parsed.TURNSTILE_SITEKEY,
  TURNSTILE_HOSTNAMES: parsed.TURNSTILE_HOSTNAMES
    ? parsed.TURNSTILE_HOSTNAMES.split(',').map((h) => h.trim()).filter(Boolean)
    : [],
};

/**
 * Returns the From address for a given email kind, falling back to EMAIL_FROM.
 * All category senders live on @askterramorph.com and are verified in Hostinger.
 */
export function emailSenderFor(kind: string): string {
  const byKind: Record<string, string | undefined> = {
    'submission.receipt': parsed.EMAIL_FROM_SUBMISSIONS,
    'submission.admin': parsed.EMAIL_FROM_ADMIN,
    'auth.password_reset': parsed.EMAIL_FROM_AUTH,
    'auth.verification': parsed.EMAIL_FROM_AUTH,
    'auth.welcome': parsed.EMAIL_FROM_AUTH,
    'finance.invoice': parsed.EMAIL_FROM_FINANCE,
    'finance.receipt': parsed.EMAIL_FROM_FINANCE,
    'support.ticket': parsed.EMAIL_FROM_SUPPORT,
    'support.reply': parsed.EMAIL_FROM_SUPPORT,
    'complaint.ack': parsed.EMAIL_FROM_COMPLAINTS,
    'complaint.escalation': parsed.EMAIL_FROM_COMPLAINTS,
    'advisory.proposal': parsed.EMAIL_FROM_ADVISORY,
    'advisory.deliverable': parsed.EMAIL_FROM_ADVISORY,
    'info.newsletter': parsed.EMAIL_FROM_INFO,
    'info.announcement': parsed.EMAIL_FROM_INFO,
    'owner.alert': parsed.EMAIL_FROM_OWNER,
    'notification.catchall': parsed.EMAIL_FROM_ADMIN,
    'notification.urgent': parsed.EMAIL_FROM_OWNER,
  };
  const mapped = byKind[kind];
  if (mapped) return mapped;
  return parsed.EMAIL_FROM;
}

/**
 * Returns the Reply-To address for a given email kind, falling back to
 * EMAIL_REPLY_TO then EMAIL_FROM.
 */
export function emailReplyToFor(_kind: string): string | undefined {
  return parsed.EMAIL_REPLY_TO ?? parsed.EMAIL_FROM;
}

export type Config = typeof config
