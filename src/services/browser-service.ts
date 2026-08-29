import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { BrowserTransport } from '../bridge/transport.js'
import { BridgeError } from '../domain/errors.js'
import { isJsonValue, type JsonValue } from '../domain/json.js'
import type { BrowserAction } from '../protocol/actions.js'
import type { ArtifactStore } from './artifact-store.js'
import { browserWorkerTaskIdOf } from '../browser-worker/state-store.js'
import { LocatorStore } from './locator-store.js'

export interface BrowserCallOptions {
  sessionId?: string
  timeoutMs?: number
}

/** Application service shared by every model-facing browser tool. */
export class BrowserService {
  constructor(
    private readonly bridge: BrowserTransport,
    private readonly artifacts: ArtifactStore,
    private readonly locators = new LocatorStore(),
  ) {}

  status(): JsonValue {
    const status = this.bridge.status()
    if (!isJsonValue(status)) throw new TypeError('Bridge status is not lossless JSON.')
    return status
  }

  async call(
    action: BrowserAction,
    input: Record<string, unknown>,
    exec: ToolRunContext,
    options: BrowserCallOptions = {},
  ): Promise<JsonValue> {
    validateActionInput(action, input)
    try {
      return await this.bridge.call(action, jsonPayload(input), {
        signal: exec.signal,
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      })
    } catch (error) {
      if (error instanceof BridgeError) {
        throw new HarnessError(error.message, error.code, { cause: error })
      }
      throw error
    }
  }

  async screenshot(
    input: Record<string, unknown>,
    exec: ToolRunContext,
    options: BrowserCallOptions = {},
  ): Promise<JsonValue> {
    const value = await this.call('page.screenshot', input, exec, options)
    return this.artifacts.saveScreenshot(value, browserWorkerTaskIdOf(exec.agent))
  }

  async networkBody(
    input: Record<string, unknown>,
    exec: ToolRunContext,
    options: BrowserCallOptions = {},
  ): Promise<JsonValue> {
    const value = await this.call('network.body', input, exec, options)
    return this.artifacts.saveNetworkBody(value, browserWorkerTaskIdOf(exec.agent))
  }

  async locator(
    input: Record<string, unknown>,
    exec: ToolRunContext,
    options: BrowserCallOptions = {},
  ): Promise<JsonValue> {
    const owner = browserWorkerTaskIdOf(exec.agent)
    if (owner === undefined) {
      throw new TypeError('Verified locator capture is restricted to an active Browser Worker task.')
    }
    this.#requireLocatorCapability(options.sessionId)
    const value = await this.call('page.locator', input, exec, options)
    return this.locators.capture(value, owner)
  }

  #requireLocatorCapability(sessionId: string | undefined): void {
    const sessions = this.bridge.status().sessions
    const session = sessionId === undefined
      ? sessions.at(-1)
      : sessions.find(candidate => candidate.id === sessionId)
    if (session && !session.capabilities.includes('page.locator')) {
      throw new HarnessError(
        `Chrome extension ${session.extensionVersion} does not support verified locators. Download and reload the current extension from the plugin settings page.`,
        'EXTENSION_UPDATE_REQUIRED',
      )
    }
  }
}

function validateActionInput(action: BrowserAction, input: Record<string, unknown>): void {
  if ('tabId' in input) {
    const tabId = input.tabId
    if (!Number.isSafeInteger(tabId) || (tabId as number) <= 0) {
      throw new TypeError('tabId must be a positive integer.')
    }
  }
  if (action === 'tabs.open' || action === 'tabs.navigate') {
    const url = input.url
    if (typeof url !== 'string') throw new TypeError('url is required.')
    if (url.length > 20_000) throw new TypeError('url must not exceed 20000 characters.')
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new TypeError('url must be an absolute URL.')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new TypeError('Only http:// and https:// URLs are supported.')
    }
  }
}

/** Removes undefined optionals and rejects values outside lossless JSON. */
export function jsonPayload(input: Record<string, unknown>): { [key: string]: JsonValue } {
  const result: { [key: string]: JsonValue } = {}
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue
    if (!isJsonValue(value)) throw new TypeError(`Browser payload field ${key} is not lossless JSON.`)
    result[key] = value
  }
  return result
}
