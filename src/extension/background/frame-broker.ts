import type { JsonValue } from '../../domain/json.js'
import { ExtensionError } from '../shared/errors.js'
import type {
  ContentCommand,
  ContentFindResult,
  ContentObserveResult,
  ContentResponse,
  FrameFindResult,
  FrameObservation,
} from '../types.js'
import type { ContentLocatorResult } from '../content/locator.js'
import { RefDirectory, type ElementTarget } from './ref-directory.js'

interface FrameContext {
  tabId: number
  frameId: number
  parentFrameId: number
  documentId: string
  documentUrl: string
  documentOrigin: string
}

type ReferencedFrame = Pick<
  FrameObservation,
  'frameId' | 'parentFrameId' | 'documentId' | 'url' | 'origin' | 'snapshotId' | 'elements'
>

export class FrameBroker {
  constructor(private readonly refs: RefDirectory) {}

  observe(tabId: number, payload: Record<string, JsonValue>): Promise<FrameObservation[]> {
    return this.queryFrames(tabId, 'page.observe', payload, (result, context) => {
      if (!isObserveResult(result)) {
        throw new ExtensionError('PROTOCOL_ERROR', 'Content script returned an invalid observation.')
      }
      return {
        frameId: context.frameId,
        parentFrameId: context.parentFrameId,
        documentId: context.documentId,
        url: context.documentUrl,
        origin: context.documentOrigin,
        snapshotId: result.snapshotId,
        text: result.text,
        elements: result.elements.map(element => ({ ...element, frameId: context.frameId })),
      }
    })
  }

  find(tabId: number, payload: Record<string, JsonValue>): Promise<FrameFindResult[]> {
    return this.queryFrames(tabId, 'page.find', payload, (result, context) => {
      if (!isFindResult(result)) {
        throw new ExtensionError('PROTOCOL_ERROR', 'Content script returned an invalid find result.')
      }
      return {
        frameId: context.frameId,
        parentFrameId: context.parentFrameId,
        documentId: context.documentId,
        url: context.documentUrl,
        origin: context.documentOrigin,
        snapshotId: result.snapshotId,
        elements: result.elements.map(element => ({ ...element, frameId: context.frameId })),
      }
    })
  }

  async executeOnRef(
    tabId: number,
    ref: string,
    action: ContentCommand['action'],
    payload: Record<string, JsonValue>,
  ): Promise<JsonValue> {
    const target = this.refs.resolve(tabId, ref)
    return this.sendToTarget(target, action, payload)
  }

  async locate(
    tabId: number,
    ref: string,
    payload: Record<string, JsonValue>,
  ): Promise<JsonValue> {
    const target = this.refs.resolve(tabId, ref)
    const result = await this.sendToTarget(target, 'page.locator', payload)
    if (!isLocatorResult(result)) {
      throw new ExtensionError('PROTOCOL_ERROR', 'Content script returned an invalid locator result.')
    }
    const locator = result as unknown as ContentLocatorResult
    const frameLocal = target.frameId !== 0
    return {
      ...locator,
      frame: {
        frameId: target.frameId,
        parentFrameId: target.parentFrameId,
        url: target.documentUrl,
        origin: target.documentOrigin,
        isMainFrame: !frameLocal,
      },
      limitations: frameLocal
        ? ['FRAME_LOCAL_SELECTOR', ...locator.limitations]
        : locator.limitations,
    } as unknown as JsonValue
  }

  async executeOnMainFrame(
    tabId: number,
    action: ContentCommand['action'],
    payload: Record<string, JsonValue>,
  ): Promise<JsonValue> {
    const contexts = await this.contexts(tabId)
    const context = contexts.find(candidate => candidate.frameId === 0)
    if (!context) {
      throw new ExtensionError('CONTENT_SCRIPT_UNAVAILABLE', 'Main frame is not controllable.')
    }
    return this.sendToContext(context, action, payload)
  }

  private async queryFrames<T extends ReferencedFrame>(
    tabId: number,
    action: 'page.observe' | 'page.find',
    payload: Record<string, JsonValue>,
    map: (result: JsonValue, context: FrameContext) => T,
  ): Promise<T[]> {
    const contexts = await this.contexts(tabId)
    if (contexts.length === 0) {
      throw new ExtensionError(
        'CONTENT_SCRIPT_UNAVAILABLE',
        'No controllable document exists in this tab.',
      )
    }
    this.refs.resetTab(tabId)
    const settled = await Promise.allSettled(contexts.map(async context => {
      const frame = map(await this.sendToContext(context, action, payload), context)
      this.refs.registerFrame(tabId, frame)
      return frame
    }))
    const frames = settled
      .flatMap(item => item.status === 'fulfilled' ? [item.value] : [])
      .sort((left, right) => left.frameId - right.frameId)
    if (frames.length === 0) {
      const failure = settled.find(item => item.status === 'rejected') as PromiseRejectedResult | undefined
      throw failure?.reason ?? new ExtensionError(
        'CONTENT_SCRIPT_UNAVAILABLE',
        'All frame queries failed.',
      )
    }
    return frames
  }

  private sendToTarget(
    target: ElementTarget,
    action: ContentCommand['action'],
    payload: Record<string, JsonValue>,
  ): Promise<JsonValue> {
    return this.send(
      target.tabId,
      target.documentId,
      { kind: 'content.command', action, payload },
    )
  }

  private sendToContext(
    context: FrameContext,
    action: ContentCommand['action'],
    payload: Record<string, JsonValue>,
  ): Promise<JsonValue> {
    return this.send(
      context.tabId,
      context.documentId,
      { kind: 'content.command', action, payload },
    )
  }

  private async send(
    tabId: number,
    documentId: string,
    command: ContentCommand,
  ): Promise<JsonValue> {
    let response: ContentResponse
    try {
      response = await chrome.tabs.sendMessage(tabId, command, { documentId }) as ContentResponse
    } catch (error) {
      throw new ExtensionError(
        'STALE_REF',
        'Document is no longer available; observe the page again.',
        { cause: error instanceof Error ? error.message : String(error) },
      )
    }
    if (!response || typeof response !== 'object') {
      throw new ExtensionError('PROTOCOL_ERROR', 'Content script returned no response.')
    }
    if (!response.ok) {
      throw new ExtensionError(response.error.code, response.error.message)
    }
    return response.result
  }

  private async contexts(tabId: number): Promise<FrameContext[]> {
    let frames: chrome.webNavigation.GetAllFrameResultDetails[] | null
    try {
      frames = await chrome.webNavigation.getAllFrames({ tabId })
    } catch (error) {
      throw new ExtensionError(
        'CONTENT_SCRIPT_UNAVAILABLE',
        'Could not enumerate the tab documents.',
        { cause: error instanceof Error ? error.message : String(error) },
      )
    }
    return (frames ?? []).flatMap(frame => {
      if (
        frame.frameId < 0
        || !frame.documentId
        || !frame.url
      ) return []
      return [{
        tabId,
        frameId: frame.frameId,
        parentFrameId: frame.parentFrameId,
        documentId: frame.documentId,
        documentUrl: frame.url,
        documentOrigin: safeOrigin(frame.url),
      }]
    })
  }
}

function isLocatorResult(value: unknown): value is ContentLocatorResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const result = value as Record<string, unknown>
  return (result.scope === 'document' || result.scope === 'shadow-root')
    && typeof result.recommended === 'object'
    && Array.isArray(result.candidates)
    && Array.isArray(result.limitations)
}

function isObserveResult(value: unknown): value is ContentObserveResult {
  return isFindResult(value)
    && typeof (value as unknown as Record<string, unknown>).text === 'string'
}

function isFindResult(value: unknown): value is ContentFindResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const result = value as Record<string, unknown>
  return typeof result.snapshotId === 'string' && Array.isArray(result.elements)
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return 'null'
  }
}
