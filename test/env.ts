import 'dotenv/config'

// Runs inside each worker before any application module is imported, so every
// value `config` reads is already in place.
const TEST_DB = 'terramorph_test'

if (!process.env.DIRECT_URL) {
  throw new Error('DIRECT_URL must be set so the test database URL can be derived')
}

const testUrl = new URL(process.env.DIRECT_URL)
testUrl.pathname = `/${TEST_DB}`
process.env.DATABASE_URL = testUrl.toString()
process.env.DIRECT_URL = testUrl.toString()

process.env.NODE_ENV = 'test'
process.env.SESSION_SECRET = 'test-session-secret-that-is-long-enough-0000'
// A developer's .env may pin a realistic per-IP ceiling. The suite issues far
// more requests than one browser would, from a single address, so a copied
// limit would turn ordinary assertions into 429s. Absence of a limit here does
// not weaken the suite: the login lockout test exercises the account lock, and
// the per-route limits are registered explicitly.
process.env.RATE_LIMIT_MAX = '1000000'
process.env.LOGIN_RATE_LIMIT_MAX = '1000000'
process.env.SEED_ADMIN_PASSWORD = 'Test-Admin-Password-123'
process.env.SEED_ADMIN_EMAIL = 'admin@test.local'
// CORS is irrelevant to inject()-based tests, but reset links are built from it.
process.env.FRONTEND_ORIGIN = 'http://localhost:5173'
// Mail is disabled by default everywhere else; the suite enables the in-memory
// provider so it can assert on admin notices, receipts and reset links.
process.env.EMAIL_ENABLED = 'true'
process.env.EMAIL_PROVIDER = 'memory'
process.env.ADMIN_NOTIFICATION_EMAIL = 'ops@test.local'
// A developer's local .env may copy notices to a catch-all/urgent inbox. Those
// are production delivery concerns; the suite asserts on the admin notice and
// submitter receipt only, so clear them to keep the outbox deterministic.
delete process.env.NOTIFICATION_CATCHALL_EMAIL
delete process.env.NOTIFICATION_URGENT_EMAIL
// A local .env may also point STORAGE_DRIVER at a real S3/R2 bucket for manual
// testing. The suite must stay hermetic: force the disk adapter so attachment
// uploads never depend on network access or a live bucket. Production keeps its
// own STORAGE_DRIVER value; this override runs only in the test setup file.
process.env.STORAGE_DRIVER = 'local'