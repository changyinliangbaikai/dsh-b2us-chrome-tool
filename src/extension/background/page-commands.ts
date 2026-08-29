import type { JsonValue } from '../../domain/json.js'
import { stringField } from '../shared/payload.js'
import type { ContentCommand } from '../types.js'
import { FrameBroker } from './frame-broker.js'
import { captureScreenshot, requireTabId } from './tab-commands.js'

export class PageCommands {
  constructor(private readonly frames: FrameBroker) {}

  async observe(payload: Record<string, unknown>): Promise<JsonValue> {
    const tabId = await requireTabId(payload)
    const frames = await this.frames.observe(tabId, payload as Record<string, JsonValue>)
    const tab = await chrome.tabs.get(tabId)
    return {
      tabId,
      url: tab.url ?? '',
      title: tab.title ?? '',
      snapshotId: frames.map(frame => frame.snapshotId).join('.'),
      elementCount: frames.reduce((count, frame) => count + frame.elements.length, 0),
      frames,
    } as unknown as JsonValue
  }

  async find(payload: Record<string, unknown>): Promise<JsonValue> {
    const tabId = await requireTabId(payload)
    const frames = await this.frames.find(tabId, payload as Record<string, JsonValue>)
    const tab = await chrome.tabs.get(tabId)
    return {
      tabId,
      url: tab.url ?? '',
      title: tab.title ?? '',
      snapshotId: frames.map(frame => frame.snapshotId).join('.'),
      elementCount: frames.reduce((count, frame) => count + frame.elements.length, 0),
      frames,
    } as unknown as JsonValue
  }

  async execute(
    action: Exclude<ContentCommand['action'], 'page.observe' | 'page.find' | 'page.locator'>,
    payload: Record<string, unknown>,
  ): Promise<JsonValue> {
    const tabId = await requireTabId(payload)
    const ref = stringField(payload, 'ref', { optional: true, maxLength: 200 })
    const jsonPayload = payload as Record<string, JsonValue>
    if (ref) return this.frames.executeOnRef(tabId, ref, action, jsonPayload)
    return this.frames.executeOnMainFrame(tabId, action, jsonPayload)
  }

  async locator(payload: Record<string, unknown>): Promise<JsonValue> {
    const tabId = await requireTabId(payload)
    const ref = stringField(payload, 'ref', { maxLength: 200 }) ?? ''
    return this.frames.locate(tabId, ref, payload as Record<string, JsonValue>)
  }

  screenshot(payload: Record<string, unknown>): Promise<JsonValue> {
    return captureScreenshot(payload)
  }
}
