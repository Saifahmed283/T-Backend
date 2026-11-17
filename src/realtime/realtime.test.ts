import type { WebSocket } from '@fastify/websocket'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { publishRealtime, realtimeHub } from './hub.js'
import { signalFor } from './route-feeds.js'
import type { RealtimeMessage } from './types.js'

const clients: Array<ReturnType<typeof realtimeHub.addClient>> = []

afterEach(() => {
  for (const client of clients) realtimeHub.removeClient(client)
  clients.length = 0
})

function fakeSocket() {
  return {
    readyState: 1,
    send: vi.fn(),
    on: vi.fn(),
    ping: vi.fn(),
    terminate: vi.fn(),
    close: vi.fn(),
  }
}

function messages(socket: { send: ReturnType<typeof vi.fn> }): RealtimeMessage[] {
  return socket.send.mock.calls.map(([raw]) => JSON.parse(raw as string) as RealtimeMessage)
}

function connect(workspaceId: string, userId: string) {
  const socket = fakeSocket()
  const client = realtimeHub.addClient({
    socket: socket as unknown as WebSocket,
    workspaceId,
    workspaceSlug: 'terramorph',
    userId,
  })
  clients.push(client)
  // Discard the hello frame so assertions only see broadcasts.
  socket.send.mockClear()
  return socket
}

describe('route → feed mapping', () => {
  it('maps content writes to the four dashboard feeds that depend on them', () => {
    expect(signalFor('POST', '/api/v1/content/:collectionId/:id/transition')).toEqual({
      action: 'content.transition',
      feeds: ['content', 'counts', 'workflow', 'activity'],
    })
    expect(signalFor('DELETE', '/api/v1/content/:collectionId/:id')?.feeds).toEqual([
      'content',
      'counts',
      'workflow',
      'activity',
    ])
  })

  it('maps role and session changes to the members/session feeds', () => {
    expect(signalFor('PATCH', '/api/v1/members/:userId')?.feeds).toContain('session')
    expect(signalFor('POST', '/api/v1/auth/password')?.feeds).toEqual(['session'])
  })

  it('treats the state-changing data-request verify GET as a write', () => {
    expect(signalFor('GET', '/api/v1/data-requests/verify')?.action).toBe(
      'dataRequest.verify',
    )
    expect(signalFor('GET', '/api/v1/content/counts')).toBeNull()
  })

  it('does not announce read-only RPC endpoints', () => {
    expect(signalFor('POST', '/api/v1/data-requests/:id/export')).toBeNull()
  })
})

describe('realtime hub fan-out', () => {
  it('sends a typed event with an id and timestamp', () => {
    const socket = connect('w1', 'u1')
    publishRealtime({ action: 'content.update', feeds: ['content'], workspaceId: 'w1' })

    const event = messages(socket)[0]
    expect(event.type).toBe('event')
    if (event.type !== 'event') return
    expect(event.event).toMatchObject({
      action: 'content.update',
      feeds: ['content'],
      workspaceId: 'w1',
    })
    expect(event.event.id).toBeTruthy()
    expect(Number.isNaN(Date.parse(event.event.at))).toBe(false)
  })

  it('only delivers to clients in the target workspace and user', () => {
    const matching = connect('w1', 'u1')
    const otherUser = connect('w1', 'u2')
    const otherWorkspace = connect('w2', 'u1')

    publishRealtime({
      action: 'session.password_changed',
      feeds: ['session'],
      workspaceId: 'w1',
      userId: 'u1',
    })

    expect(matching.send).toHaveBeenCalledTimes(1)
    expect(otherUser.send).not.toHaveBeenCalled()
    expect(otherWorkspace.send).not.toHaveBeenCalled()
  })

  it('reaches every client in a workspace when no user is targeted', () => {
    const first = connect('w1', 'u1')
    const second = connect('w1', 'u2')
    const other = connect('w2', 'u3')

    publishRealtime({
      action: 'content.create',
      feeds: ['content', 'counts', 'workflow', 'activity'],
      workspaceId: 'w1',
    })

    expect(first.send).toHaveBeenCalledTimes(1)
    expect(second.send).toHaveBeenCalledTimes(1)
    expect(other.send).not.toHaveBeenCalled()
  })

  it('broadcasts session events without a workspace filter', () => {
    const first = connect('w1', 'u1')
    const second = connect('w2', 'u2')

    publishRealtime({ action: 'session.login', feeds: ['session'] })

    expect(first.send).toHaveBeenCalledTimes(1)
    expect(second.send).toHaveBeenCalledTimes(1)
  })
})
