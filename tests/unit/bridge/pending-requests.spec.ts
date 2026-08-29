import { afterEach, describe, expect, it, vi } from 'vitest'
import { PendingRequestStore } from '../../../src/bridge/pending-requests.js'

afterEach(() => {
  vi.useRealTimers()
})

describe('PendingRequestStore', () => {
  it('resolves a request once and removes it from the store', async () => {
    const store = new PendingRequestStore(2)
    const result = store.create('r1', 's1', 1_000, undefined)

    expect(store.size).toBe(1)
    expect(store.resolve('r1', { ok: true })).toBe(true)
    expect(store.resolve('r1', null)).toBe(false)
    await expect(result).resolves.toEqual({ ok: true })
    expect(store.size).toBe(0)
  })

  it('rejects a request and preserves unrelated sessions', async () => {
    const store = new PendingRequestStore(3)
    const first = store.create('r1', 's1', 1_000, undefined)
    const second = store.create('r2', 's2', 1_000, undefined)

    store.rejectSession('s1', new Error('session lost'))
    await expect(first).rejects.toThrow('session lost')
    expect(store.size).toBe(1)

    store.resolve('r2', 'still connected')
    await expect(second).resolves.toBe('still connected')
  })

  it('rejects all requests during bridge shutdown', async () => {
    const store = new PendingRequestStore(3)
    const first = store.create('r1', 's1', 1_000, undefined)
    const second = store.create('r2', 's2', 1_000, undefined)

    store.rejectAll(new Error('bridge stopped'))
    await expect(first).rejects.toThrow('bridge stopped')
    await expect(second).rejects.toThrow('bridge stopped')
    expect(store.size).toBe(0)
  })

  it('enforces backpressure without disturbing an accepted request', async () => {
    const store = new PendingRequestStore(1)
    const accepted = store.create('r1', 's1', 1_000, undefined)

    expect(() => store.create('r2', 's1', 1_000, undefined))
      .toThrow('Too many pending browser requests (1)')
    expect(store.size).toBe(1)

    store.resolve('r1', 'done')
    await expect(accepted).resolves.toBe('done')
  })

  it('times out and removes an unanswered request', async () => {
    vi.useFakeTimers()
    const store = new PendingRequestStore(1)
    const result = store.create('r1', 's1', 250, undefined)
    const assertion = expect(result).rejects.toThrow('timed out after 250ms')

    await vi.advanceTimersByTimeAsync(250)
    await assertion
    expect(store.size).toBe(0)
  })

  it('honors both an already-aborted signal and a later abort', async () => {
    const store = new PendingRequestStore(2)
    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    expect(() => store.create('r1', 's1', 1_000, alreadyAborted.signal))
      .toThrow(expect.objectContaining({ name: 'AbortError' }))

    const controller = new AbortController()
    const pending = store.create('r2', 's1', 1_000, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(store.size).toBe(0)
  })

  it('rejects duplicate request IDs without orphaning the earlier promise', async () => {
    const store = new PendingRequestStore(2)
    const original = store.create('r1', 's1', 1_000, undefined)

    expect(() => store.create('r1', 's1', 1_000, undefined))
      .toThrow('Duplicate browser request ID: r1')
    expect(store.size).toBe(1)

    expect(store.resolve('r1', 'original result')).toBe(true)
    await expect(original).resolves.toBe('original result')
  })

  it('only allows the owning extension session to settle a request', async () => {
    const store = new PendingRequestStore(2)
    const result = store.create('r1', 'session-owner', 1_000, undefined)

    expect(store.resolveForSession('r1', 'different-session', 'forged')).toBe(false)
    expect(store.rejectForSession('r1', 'different-session', new Error('forged'))).toBe(false)
    expect(store.size).toBe(1)

    expect(store.resolveForSession('r1', 'session-owner', 'trusted')).toBe(true)
    await expect(result).resolves.toBe('trusted')
  })

  it('reports missing rejections and permits the owner to reject', async () => {
    const store = new PendingRequestStore(2)
    expect(store.reject('missing', new Error('missing'))).toBe(false)

    const result = store.create('r1', 'session-owner', 1_000, undefined)
    expect(store.rejectForSession('r1', 'session-owner', new Error('owned failure'))).toBe(true)
    await expect(result).rejects.toThrow('owned failure')
  })

  it('invokes abort and timeout hooks exactly once', async () => {
    vi.useFakeTimers()
    const onAbort = vi.fn()
    const onTimeout = vi.fn()
    const store = new PendingRequestStore(2)
    const controller = new AbortController()
    const aborted = store.create('abort', 's1', 500, controller.signal, { onAbort, onTimeout })
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
    expect(onAbort).toHaveBeenCalledOnce()
    expect(onTimeout).not.toHaveBeenCalled()

    const timedOut = store.create('timeout', 's1', 500, undefined, { onAbort, onTimeout })
    const assertion = expect(timedOut).rejects.toThrow('timed out after 500ms')
    await vi.advanceTimersByTimeAsync(500)
    await assertion
    expect(onTimeout).toHaveBeenCalledOnce()
  })
})
