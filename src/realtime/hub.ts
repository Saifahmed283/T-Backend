import { randomUUID } from 'node:crypto'
import type { WebSocket } from '@fastify/websocket'
import type { FastifyBaseLogger } from 'fastify'
import { Redis } from 'ioredis'

import { config } from '../config/config.js'
import {
  REALTIME_FEEDS,
  type RealtimeEnvelope,
  type RealtimeEvent,
  type RealtimeMessage,
  type RealtimePublishInput,
} from './types.js'

const CHANNEL = 'terramorph:realtime'
const HEARTBEAT_MS = 30_000

type Client = {
  socket: WebSocket
  id: string
  workspaceId?: string
  workspaceSlug?: string
  userId?: string
  alive: boolean
}

type Logger = Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>

/**
 * One socket hub per API process.
 *
 * Local clients receive an event immediately. When REDIS_URL is configured a
 * copy is also published to a Redis channel so clients attached to *other* API
 * instances receive it; the origin id prevents an instance from delivering its
 * own publication twice. Without Redis the in-process fan-out still works,
 * which keeps local development and single-instance deployments fully live.
 */
class RealtimeHub {
  private readonly instanceId = randomUUID()
  private readonly clients = new Set<Client>()
  private publisher?: Redis
  private subscriber?: Redis
  private logger?: Logger
  private heartbeat?: NodeJS.Timeout
  private started = false
  private remoteReady = false

  async start(logger?: Logger): Promise<void> {
    if (this.started) return
    this.started = true
    this.logger = logger

    this.heartbeat = setInterval(() => this.sweep(), HEARTBEAT_MS)
    this.heartbeat.unref?.()

    if (!config.REDIS_URL) {
      logger?.info({ realtime: 'in-process' }, 'Realtime hub started')
      return
    }

    const options = {
      lazyConnect: true,
      connectTimeout: 2_000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (times: number) => Math.min(times * 250, 5_000),
    }

    try {
      this.publisher = new Redis(config.REDIS_URL, options)
      this.subscriber = this.publisher.duplicate()
      for (const redis of [this.publisher, this.subscriber]) {
        redis.on('error', (err) => logger?.warn({ err }, 'Realtime Redis error'))
      }
      this.publisher.on('ready', () => {
        this.remoteReady = true
      })
      this.publisher.on('close', () => {
        this.remoteReady = false
      })
      this.subscriber.on('message', (_channel, message) => this.receiveRemote(message))
      await Promise.all([this.publisher.connect(), this.subscriber.connect()])
      await this.subscriber.subscribe(CHANNEL)
      logger?.info({ realtime: 'redis' }, 'Realtime hub started')
    } catch (err) {
      // A cache outage never breaks a request; the same applies to realtime.
      logger?.warn({ err }, 'Realtime Redis unavailable — using in-process fan-out only')
    }
  }

  addClient(input: {
    socket: WebSocket
    workspaceId?: string
    workspaceSlug?: string
    userId?: string
  }): Client {
    const client: Client = { ...input, id: randomUUID(), alive: true }
    this.clients.add(client)

    const hello: RealtimeMessage = {
      type: 'hello',
      at: new Date().toISOString(),
      instance: this.instanceId,
      feeds: REALTIME_FEEDS,
    }
    this.send(client, hello)

    client.socket.on('pong', () => {
      client.alive = true
    })
    client.socket.on('message', (raw: unknown) => {
      // Browsers cannot send WebSocket control frames, so liveness is checked
      // with a tiny JSON ping/pong on top of the socket.
      try {
        const parsed = JSON.parse(String(raw)) as { type?: string }
        if (parsed.type === 'ping') {
          this.send(client, { type: 'pong', at: new Date().toISOString() })
        }
      } catch {
        /* Ignore anything that is not our protocol. */
      }
    })
    client.socket.on('error', (err: unknown) => {
      this.logger?.warn({ err, clientId: client.id }, 'Realtime socket error')
    })
    client.socket.on('close', () => this.removeClient(client))
    return client
  }

  removeClient(client: Client): void {
    this.clients.delete(client)
  }

  /** Fan out a change. Never throws — broadcasting must not fail a write. */
  publish(input: RealtimePublishInput): void {
    const event: RealtimeEvent = {
      ...input,
      id: randomUUID(),
      at: new Date().toISOString(),
    }

    // Local first: the tab that made the edit sees the update without waiting
    // for a Redis round trip.
    this.deliver(event)

    if (this.publisher && this.remoteReady) {
      const envelope: RealtimeEnvelope = { origin: this.instanceId, event }
      void this.publisher.publish(CHANNEL, JSON.stringify(envelope)).catch((err) => {
        this.logger?.warn({ err }, 'Realtime publish failed')
      })
    }
  }

  private receiveRemote(message: string): void {
    try {
      const envelope = JSON.parse(message) as RealtimeEnvelope
      if (!envelope || envelope.origin === this.instanceId || !envelope.event) return
      this.deliver(envelope.event)
    } catch {
      /* Ignore malformed messages on the channel. */
    }
  }

  private deliver(event: RealtimeEvent): void {
    const message: RealtimeMessage = { type: 'event', event }
    for (const client of this.clients) {
      if (event.workspaceId && client.workspaceId !== event.workspaceId) continue
      if (event.workspaceSlug && client.workspaceSlug !== event.workspaceSlug) continue
      if (event.userId && client.userId !== event.userId) continue
      this.send(client, message)
    }
  }

  private send(client: Client, message: RealtimeMessage): void {
    // 1 === WebSocket.OPEN (kept numeric so no runtime `ws` import is needed).
    if (client.socket.readyState !== 1) return
    try {
      client.socket.send(JSON.stringify(message))
    } catch (err) {
      this.logger?.warn({ err, clientId: client.id }, 'Realtime send failed')
    }
  }

  private sweep(): void {
    for (const client of this.clients) {
      if (!client.alive) {
        client.socket.terminate()
        this.clients.delete(client)
        continue
      }
      client.alive = false
      try {
        client.socket.ping()
      } catch {
        client.socket.terminate()
        this.clients.delete(client)
      }
    }
  }

  async close(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat)
    for (const client of this.clients) {
      try {
        client.socket.close(1001, 'server shutting down')
      } catch {
        client.socket.terminate()
      }
    }
    this.clients.clear()
    try {
      if (this.subscriber) await this.subscriber.unsubscribe(CHANNEL)
      if (this.publisher) await this.publisher.quit()
    } catch {
      this.publisher?.disconnect()
      this.subscriber?.disconnect()
    }
    this.started = false
    this.remoteReady = false
  }
}

export const realtimeHub = new RealtimeHub()

export function publishRealtime(input: RealtimePublishInput): void {
  realtimeHub.publish(input)
}

export async function closeRealtime(): Promise<void> {
  await realtimeHub.close()
}
