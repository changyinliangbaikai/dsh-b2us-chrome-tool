import type { JsonValue } from '../domain/json.js'

interface PendingRequest {
  sessionId: string
  resolve: (value: JsonValue) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
  removeAbortListener: () => void
}

export interface PendingRequestHooks {
  onAbort?: () => void
  onTimeout?: () => void
}

export class PendingRequestStore {
  readonly #requests = new Map<string, PendingRequest>()

  constructor(private readonly limit: number) {}

  create(
    requestId: string,
    sessionId: string,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    hooks: PendingRequestHooks = {},
  ): Promise<JsonValue> {
    if (signal?.aborted) throw abortError()
    if (this.#requests.has(requestId)) {
      throw new Error(`Duplicate browser request ID: ${requestId}`)
    }
    if (this.#requests.size >= this.limit) {
      throw new Error(`Too many pending browser requests (${this.limit}).`)
    }

    return new Promise<JsonValue>((resolve, reject) => {
      const onAbort = () => {
        hooks.onAbort?.()
        this.reject(requestId, abortError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        hooks.onTimeout?.()
        this.reject(requestId, new Error(`Browser request timed out after ${timeoutMs}ms.`))
      }, timeoutMs)
      timer.unref()

      this.#requests.set(requestId, {
        sessionId,
        resolve,
        reject,
        timer,
        removeAbortListener: () => signal?.removeEventListener('abort', onAbort),
      })
    })
  }

  resolve(requestId: string, value: JsonValue): boolean {
    const request = this.#take(requestId)
    if (!request) return false
    request.resolve(value)
    return true
  }

  resolveForSession(requestId: string, sessionId: string, value: JsonValue): boolean {
    if (!this.#belongsTo(requestId, sessionId)) return false
    return this.resolve(requestId, value)
  }

  reject(requestId: string, error: Error): boolean {
    const request = this.#take(requestId)
    if (!request) return false
    request.reject(error)
    return true
  }

  rejectForSession(requestId: string, sessionId: string, error: Error): boolean {
    if (!this.#belongsTo(requestId, sessionId)) return false
    return this.reject(requestId, error)
  }

  rejectSession(sessionId: string, error: Error): void {
    for (const [requestId, request] of this.#requests) {
      if (request.sessionId === sessionId) this.reject(requestId, error)
    }
  }

  rejectAll(error: Error): void {
    for (const requestId of [...this.#requests.keys()]) this.reject(requestId, error)
  }

  #take(requestId: string): PendingRequest | undefined {
    const request = this.#requests.get(requestId)
    if (!request) return undefined
    this.#requests.delete(requestId)
    clearTimeout(request.timer)
    request.removeAbortListener()
    return request
  }

  #belongsTo(requestId: string, sessionId: string): boolean {
    return this.#requests.get(requestId)?.sessionId === sessionId
  }

  get size(): number {
    return this.#requests.size
  }
}

function abortError(): Error {
  return new DOMException('Browser request aborted.', 'AbortError')
}
