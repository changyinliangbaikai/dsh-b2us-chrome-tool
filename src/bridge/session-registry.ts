import type WebSocket from 'ws'
import type { ClientDescriptor } from '../protocol/messages.js'

export interface ExtensionSession {
  id: string
  socket: WebSocket
  client: ClientDescriptor
  connectedAt: number
  lastSeenAt: number
}

export interface PublicSession {
  id: string
  extensionId: string
  extensionVersion: string
  capabilities: string[]
  connectedAt: string
  lastSeenAt: string
}

export class SessionRegistry {
  readonly #sessions = new Map<string, ExtensionSession>()
  #activeSessionId: string | undefined

  constructor(private readonly maxSessions: number) {}

  add(session: ExtensionSession): void {
    if (this.#sessions.size >= this.maxSessions) {
      throw new Error(`Bridge accepts at most ${this.maxSessions} sessions.`)
    }
    this.#sessions.set(session.id, session)
    this.#activeSessionId = session.id
  }

  remove(sessionId: string): ExtensionSession | undefined {
    const removed = this.#sessions.get(sessionId)
    this.#sessions.delete(sessionId)
    if (this.#activeSessionId === sessionId) {
      this.#activeSessionId = [...this.#sessions.keys()].at(-1)
    }
    return removed
  }

  get(sessionId?: string): ExtensionSession | undefined {
    const resolvedId = sessionId ?? this.#activeSessionId
    return resolvedId ? this.#sessions.get(resolvedId) : undefined
  }

  touch(sessionId: string, timestamp = Date.now()): void {
    const session = this.#sessions.get(sessionId)
    if (session) session.lastSeenAt = timestamp
  }

  listInternal(): ExtensionSession[] {
    return [...this.#sessions.values()]
  }

  list(): PublicSession[] {
    return this.listInternal().map(session => ({
      id: session.id,
      extensionId: session.client.extensionId,
      extensionVersion: session.client.extensionVersion,
      capabilities: [...session.client.capabilities],
      connectedAt: new Date(session.connectedAt).toISOString(),
      lastSeenAt: new Date(session.lastSeenAt).toISOString(),
    }))
  }

  clear(): void {
    this.#sessions.clear()
    this.#activeSessionId = undefined
  }

  get size(): number {
    return this.#sessions.size
  }
}
