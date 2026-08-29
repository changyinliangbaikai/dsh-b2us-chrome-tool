import type { JsonValue } from '../../domain/json.js'
import { ExtensionError, invariant } from '../shared/errors.js'
import { booleanField, enumField, integerField, stringField } from '../shared/payload.js'

export async function listTabs(): Promise<JsonValue> {
  const tabs = await chrome.tabs.query({})
  return { tabs: tabs.flatMap(tab => tab.id === undefined ? [] : [describeTab(tab)]) }
}

export async function openTab(payload: Record<string, unknown>): Promise<JsonValue> {
  const url = safePageUrl(stringField(payload, 'url', { maxLength: 20_000 }) ?? '')
  const active = booleanField(payload, 'active', true)
  const tab = await chrome.tabs.create({ url, active })
  invariant(tab.id !== undefined, 'TAB_NOT_FOUND', 'Chrome did not assign a tab ID.')
  return { tab: describeTab(tab) }
}

export async function navigateTab(payload: Record<string, unknown>): Promise<JsonValue> {
  const tabId = integerField(payload, 'tabId', { min: 0 }) ?? -1
  const url = safePageUrl(stringField(payload, 'url', { maxLength: 20_000 }) ?? '')
  const tab = await getTab(tabId)
  const updated = await chrome.tabs.update(tab.id, { url })
  invariant(updated, 'TAB_NOT_FOUND', `Tab ${tabId} no longer exists.`)
  return { tab: describeTab(updated) }
}

export async function closeTab(payload: Record<string, unknown>): Promise<JsonValue> {
  const tabId = integerField(payload, 'tabId', { min: 0 }) ?? -1
  await getTab(tabId)
  await chrome.tabs.remove(tabId)
  return { closed: true, tabId }
}

export async function captureScreenshot(payload: Record<string, unknown>): Promise<JsonValue> {
  const tabId = integerField(payload, 'tabId', { min: 0 }) ?? -1
  const format = enumField(payload, 'format', ['png', 'jpeg'] as const, 'png') ?? 'png'
  const quality = integerField(payload, 'quality', {
    optional: true,
    min: 0,
    max: 100,
  })
  await getTab(tabId)
  const target = { tabId }
  let attachedHere = false
  let attachError: unknown
  try {
    await chrome.debugger.attach(target, '1.3')
    attachedHere = true
  } catch (error) {
    attachError = error
  }
  try {
    const options: Record<string, unknown> = {
      format,
      fromSurface: true,
      captureBeyondViewport: false,
      ...(format === 'jpeg' && quality !== undefined ? { quality } : {}),
    }
    const result = await chrome.debugger.sendCommand(
      target,
      'Page.captureScreenshot',
      options,
    ) as { data?: unknown } | undefined
    if (typeof result?.data !== 'string' || result.data.length === 0) {
      throw new Error('Chrome returned no screenshot data.')
    }
    return { dataUrl: `data:image/${format};base64,${result.data}`, format }
  } catch (error) {
    throw new ExtensionError(
      'SCREENSHOT_FAILED',
      'Could not capture the Chrome tab.',
      {
        cause: error instanceof Error ? error.message : String(error),
        ...(attachError === undefined
          ? {}
          : { attachCause: attachError instanceof Error ? attachError.message : String(attachError) }),
      },
    )
  } finally {
    if (attachedHere) await chrome.debugger.detach(target).catch(() => undefined)
  }
}

export async function requireTabId(payload: Record<string, unknown>): Promise<number> {
  const tabId = integerField(payload, 'tabId', { min: 0 }) ?? -1
  await getTab(tabId)
  return tabId
}

async function getTab(tabId: number): Promise<chrome.tabs.Tab> {
  try {
    return await chrome.tabs.get(tabId)
  } catch {
    throw new ExtensionError('TAB_NOT_FOUND', `Tab ${tabId} does not exist.`)
  }
}

function describeTab(tab: chrome.tabs.Tab): JsonValue {
  return {
    id: tab.id ?? -1,
    windowId: tab.windowId,
    index: tab.index,
    active: tab.active,
    pinned: tab.pinned,
    title: tab.title ?? '',
    url: tab.url ?? tab.pendingUrl ?? '',
    status: tab.status ?? 'unloaded',
  }
}

function safePageUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ExtensionError('INVALID_PAYLOAD', 'url must be absolute.')
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new ExtensionError('UNSUPPORTED_CONTEXT', 'Only HTTP and HTTPS pages are controllable.')
  }
  return url.href
}
