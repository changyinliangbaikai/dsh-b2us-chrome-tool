import { describe, expect, it, vi } from 'vitest'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { BrowserTransport, BridgeStatus, CallOptions } from '../../../src/bridge/transport.js'
import type { JsonValue } from '../../../src/domain/json.js'
import { BridgeError } from '../../../src/domain/errors.js'
import type { BrowserAction } from '../../../src/protocol/actions.js'
import type { ArtifactStore } from '../../../src/services/artifact-store.js'
import { BrowserService, jsonPayload } from '../../../src/services/browser-service.js'

interface CallRecord {
  action: BrowserAction
  payload: Record<string, JsonValue>
  options?: CallOptions
}

function fixture(overrides: {
  status?: unknown
  result?: JsonValue
  error?: unknown
} = {}): {
  service: BrowserService
  calls: CallRecord[]
  saveScreenshot: ReturnType<typeof vi.fn>
  saveNetworkBody: ReturnType<typeof vi.fn>
} {
  const calls: CallRecord[] = []
  const bridge: BrowserTransport = {
    async start() {},
    async stop() {},
    status: () => (overrides.status ?? {
      state: 'listening',
      address: 'ws://127.0.0.1:17321',
      pendingRequests: 0,
      sessions: [],
    }) as BridgeStatus,
    async call(action, payload, options) {
      calls.push({ action, payload, ...(options === undefined ? {} : { options }) })
      if (overrides.error !== undefined) throw overrides.error
      return overrides.result ?? { ok: true }
    },
  }
  const saveScreenshot = vi.fn(async (value: JsonValue) => ({ screenshot: value }))
  const saveNetworkBody = vi.fn(async (value: JsonValue) => ({ networkBody: value }))
  const artifacts = { saveScreenshot, saveNetworkBody } as unknown as ArtifactStore
  return { service: new BrowserService(bridge, artifacts), calls, saveScreenshot, saveNetworkBody }
}

function exec(signal = new AbortController().signal): ToolRunContext {
  return { signal } as ToolRunContext
}

function workerExec(owner = 'browser-task:locator-owner'): ToolRunContext {
  return {
    signal: new AbortController().signal,
    agent: { options: { browserWorkerTaskId: owner } } as unknown as Agent,
  } as ToolRunContext
}

function locatorBundle(): JsonValue {
  const candidate = {
    type: 'css', value: 'button[data-testid="save"]', matchCount: 1,
    verified: true, stability: 'high', strategy: 'test-attribute',
  }
  return {
    frame: {
      frameId: 0, parentFrameId: -1, url: 'https://example.test/',
      origin: 'https://example.test', isMainFrame: true,
    },
    scope: 'document', recommended: candidate, candidates: [candidate], limitations: [],
  }
}

describe('BrowserService', () => {
  it('returns a lossless bridge status and rejects an invalid status', () => {
    expect(fixture().service.status()).toMatchObject({ state: 'listening' })
    expect(() => fixture({ status: { value: Number.NaN } }).service.status())
      .toThrow('Bridge status is not lossless JSON')
  })

  it('validates, sanitizes, and forwards a call with execution options', async () => {
    const { service, calls } = fixture()
    const controller = new AbortController()
    await expect(service.call('tabs.navigate', {
      tabId: 7,
      url: 'https://example.test/path',
      optional: undefined,
      nested: { ok: true },
    }, exec(controller.signal), {
      sessionId: 'session-1',
      timeoutMs: 2_500,
    })).resolves.toEqual({ ok: true })

    expect(calls).toEqual([{
      action: 'tabs.navigate',
      payload: {
        tabId: 7,
        url: 'https://example.test/path',
        nested: { ok: true },
      },
      options: {
        signal: controller.signal,
        sessionId: 'session-1',
        timeoutMs: 2_500,
      },
    }])
  })

  it('omits absent session and timeout options and accepts both HTTP schemes', async () => {
    const { service, calls } = fixture()
    await service.call('tabs.open', { url: 'http://example.test/' }, exec())
    await service.call('tabs.navigate', { tabId: 1, url: 'https://example.test/' }, exec(), {})
    expect(calls[0]?.options).toEqual({ signal: expect.any(AbortSignal) })
    expect(calls[1]?.options).toEqual({ signal: expect.any(AbortSignal) })
  })

  it('maps bridge error codes into Harness tool failures and preserves other errors', async () => {
    const bridgeError = new BridgeError('The page changed.', 'STALE_REF', { ref: 'opaque' })
    const mapped = fixture({ error: bridgeError }).service.call(
      'page.click', { tabId: 1, ref: 'opaque' }, exec(),
    )
    await expect(mapped).rejects.toMatchObject({
      name: 'HarnessError', code: 'STALE_REF', message: 'The page changed.', cause: bridgeError,
    })
    await expect(mapped).rejects.toBeInstanceOf(HarnessError)

    const ordinary = new TypeError('ordinary failure')
    await expect(fixture({ error: ordinary }).service.call(
      'tabs.list', {}, exec(),
    )).rejects.toBe(ordinary)
  })

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid tab id %s',
    async tabId => {
      await expect(fixture().service.call('tabs.close', { tabId }, exec()))
        .rejects.toThrow('tabId must be a positive integer')
    },
  )

  it('rejects missing, excessive, relative, malformed, and unsupported URLs', async () => {
    const service = fixture().service
    await expect(service.call('tabs.open', {}, exec())).rejects.toThrow('url is required')
    await expect(service.call('tabs.open', { url: `https://example.test/${'x'.repeat(20_000)}` }, exec()))
      .rejects.toThrow('must not exceed 20000')
    await expect(service.call('tabs.open', { url: '/relative' }, exec()))
      .rejects.toThrow('absolute URL')
    await expect(service.call('tabs.open', { url: 'http://[invalid' }, exec()))
      .rejects.toThrow('absolute URL')
    await expect(service.call('tabs.open', { url: 'file:///tmp/private' }, exec()))
      .rejects.toThrow('Only http:// and https://')
  })

  it('persists screenshot and network-body results through the artifact boundary', async () => {
    const result = { body: 'payload' }
    const { service, saveScreenshot, saveNetworkBody } = fixture({ result })
    await expect(service.screenshot({ tabId: 1 }, exec(), { sessionId: 's1' }))
      .resolves.toEqual({ screenshot: result })
    await expect(service.networkBody({ tabId: 1, requestId: 'r1' }, exec(), { timeoutMs: 400 }))
      .resolves.toEqual({ networkBody: result })
    expect(saveScreenshot).toHaveBeenCalledWith(result, undefined)
    expect(saveNetworkBody).toHaveBeenCalledWith(result, undefined)
  })

  it('binds artifacts created by a Browser Worker to its process-local task owner', async () => {
    const result = { dataUrl: 'opaque' }
    const { service, saveScreenshot } = fixture({ result })
    const owner = 'browser-task:owner-1'
    const context = {
      signal: new AbortController().signal,
      agent: { options: { browserWorkerTaskId: owner } } as unknown as Agent,
    } as ToolRunContext
    await service.screenshot({ tabId: 1 }, context)
    expect(saveScreenshot).toHaveBeenCalledWith(result, owner)
  })

  it('captures locator text behind an opaque Worker-owned reference', async () => {
    const status = {
      state: 'listening', address: 'ws://127.0.0.1:17321', pendingRequests: 0,
      sessions: [{
        id: 'current', extensionId: 'extension', extensionVersion: '0.4.0',
        capabilities: ['page.locator'], connectedAt: '', lastSeenAt: '',
      }],
    }
    const { service, calls } = fixture({ status, result: locatorBundle() })
    await expect(service.locator({ tabId: 4, ref: 'opaque' }, exec()))
      .rejects.toThrow('restricted to an active Browser Worker')
    const captured = await service.locator(
      { tabId: 4, ref: 'opaque', formats: ['css'] }, workerExec(), { sessionId: 'current' },
    )
    expect(captured).toMatchObject({ locator: { frameId: 0, formats: ['css'], candidateCount: 1 } })
    expect(JSON.stringify(captured)).not.toContain('data-testid')
    expect(calls).toEqual([expect.objectContaining({
      action: 'page.locator',
      payload: { tabId: 4, ref: 'opaque', formats: ['css'] },
      options: expect.objectContaining({ sessionId: 'current' }),
    })])
  })

  it('fails fast with an actionable update error for an older selected extension', async () => {
    const old = {
      id: 'old', extensionId: 'extension', extensionVersion: '0.3.2',
      capabilities: ['page.find'], connectedAt: '', lastSeenAt: '',
    }
    const current = { ...old, id: 'current', extensionVersion: '0.4.0', capabilities: ['page.locator'] }
    const status = {
      state: 'listening', address: 'ws://127.0.0.1:17321', pendingRequests: 0,
      sessions: [current, old],
    }
    const { service, calls } = fixture({ status, result: locatorBundle() })
    await expect(service.locator({ tabId: 4, ref: 'opaque' }, workerExec()))
      .rejects.toMatchObject({ code: 'EXTENSION_UPDATE_REQUIRED' })
    await expect(service.locator(
      { tabId: 4, ref: 'opaque' }, workerExec(), { sessionId: 'old' },
    )).rejects.toThrow('Download and reload')
    await expect(service.locator(
      { tabId: 4, ref: 'opaque' }, workerExec(), { sessionId: 'missing' },
    )).resolves.toMatchObject({ locator: { candidateCount: 1 } })
    expect(calls).toHaveLength(1)
  })
})

describe('jsonPayload', () => {
  it('keeps all lossless JSON roots and removes undefined optionals', () => {
    expect(jsonPayload({
      string: 'value',
      number: 2,
      boolean: false,
      null: null,
      array: [1, 2],
      object: { nested: true },
      omitted: undefined,
    })).toEqual({
      string: 'value',
      number: 2,
      boolean: false,
      null: null,
      array: [1, 2],
      object: { nested: true },
    })
  })

  it('rejects any field outside lossless JSON', () => {
    expect(() => jsonPayload({ invalid: Number.NaN }))
      .toThrow('field invalid is not lossless JSON')
  })
})
