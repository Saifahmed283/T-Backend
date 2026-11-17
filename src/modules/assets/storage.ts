import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { config } from '../../config/config.js'
import { AppError } from '../errors.js'

export { ALLOWED_MIME_TYPES }

// Allowed MIME types for uploads. Kept deliberately small: website imagery,
// PDFs and the Word documents people actually attach as CVs. Must stay in sync
// with assets.service.ts ALLOWED_MIME_TYPES.
const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
])

function validateMimeType(mimeType: string): void {
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new AppError(400, `File type ${mimeType} is not allowed`, 'INVALID_FILE_TYPE')
  }
}

const STORAGE_ROOT = resolve(process.cwd(), config.LOCAL_STORAGE_DIR)

/* The local adapter is the dev/test default. Production is forced onto S3 by
   config validation, so the two paths here can never both be live. */
function localPath(key: string): string {
  const target = resolve(STORAGE_ROOT, key)
  if (isAbsolute(key) || key.includes('\\') || !target.startsWith(STORAGE_ROOT + sep)) {
    throw new AppError(400, 'Invalid storage key', 'INVALID_STORAGE_KEY')
  }
  return target
}

let client: S3Client | undefined

function getClient(): S3Client {
  if (config.STORAGE_DRIVER !== 's3' || !config.STORAGE_ENABLED) {
    throw new AppError(503, 'Object storage is not configured', 'STORAGE_NOT_CONFIGURED')
  }
  if (!client) {
    client = new S3Client({
      endpoint: config.S3_ENDPOINT,
      region: config.S3_REGION,
      forcePathStyle: config.S3_FORCE_PATH_STYLE ?? false,
      // Bound SDK-level retries so one slow bucket cannot multiply the wait.
      maxAttempts: 2,
      credentials: {
        accessKeyId: config.S3_ACCESS_KEY_ID as string,
        secretAccessKey: config.S3_SECRET_ACCESS_KEY as string,
      },
    })
  }
  return client
}

export function storageEnabled(): boolean {
  return config.STORAGE_ENABLED
}

function publicUrl(key: string): string {
  if (config.STORAGE_DRIVER === 'local') return `/api/v1/files/${key}`
  const base = config.S3_PUBLIC_BASE_URL ?? `${config.S3_ENDPOINT}/${config.S3_BUCKET}`
  return `${base.replace(/\/$/, '')}/${key}`
}

export type PutObjectInput = {
  key: string
  body: Buffer
  contentType: string
}

export type StoredObject = {
  bytes: Buffer
  contentType: string
}

// Every external call gets a hard deadline. Without one a stalled object store
// holds the request (and its database connection) until the platform kills it.
function timeoutSignal(): AbortSignal {
  return AbortSignal.timeout(config.S3_TIMEOUT_MS)
}

export async function putObject(input: PutObjectInput): Promise<{ key: string; url: string }> {
  validateMimeType(input.contentType)
  if (config.STORAGE_DRIVER === 'local') {
    const path = localPath(input.key)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, input.body)
    return { key: input.key, url: publicUrl(input.key) }
  }
  const s3 = getClient()
  await s3.send(
    new PutObjectCommand({
      Bucket: config.S3_BUCKET,
      Key: input.key,
      Body: input.body,
      ContentType: input.contentType,
      CacheControl: 'public, max-age=31536000, immutable',
    }),
    { abortSignal: timeoutSignal() },
  )
  return { key: input.key, url: publicUrl(input.key) }
}

export async function readObject(key: string, contentType: string): Promise<StoredObject> {
  if (config.STORAGE_DRIVER === 'local') {
    const bytes = await readFile(localPath(key))
    return { bytes, contentType }
  }
  const s3 = getClient()
  const result = await s3.send(
    new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: key }),
    { abortSignal: timeoutSignal() },
  )
  const bytes = Buffer.from(await result.Body!.transformToByteArray())
  return { bytes, contentType: result.ContentType ?? contentType }
}

export async function deleteObject(key: string): Promise<void> {
  // Deleting is best-effort: a missing object should not fail the API call once
  // the database row is being removed anyway.
  if (!config.STORAGE_ENABLED) return
  try {
    if (config.STORAGE_DRIVER === 'local') {
      await unlink(localPath(key))
      return
    }
    const s3 = getClient()
    await s3.send(new DeleteObjectCommand({ Bucket: config.S3_BUCKET, Key: key }), { abortSignal: timeoutSignal() })
  } catch {
    // A missing file is not an error for a cleanup path.
  }
}
