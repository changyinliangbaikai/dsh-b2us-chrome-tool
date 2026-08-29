import type { JsonValue } from '../../domain/json.js'
import { ExtensionError } from '../shared/errors.js'
import { booleanField, integerField, stringField } from '../shared/payload.js'
import { isSensitiveNetworkUrl, redactBody, redactHeaders, redactUrl } from './redaction.js'
import {
  BODY_MIME,
  DEFAULT_MAX_BODY_BYTES,
  MAX_BODY_BYTES,
  createCaptureSession,
  decodeBase64,
  findRequest,
  isRecord,
  parseResourceTypes,
  requestSummary,
  storeRequest,
  storeResponseBody,
  truncateUtf8,
  type CaptureSession,
  type DebuggerTarget,
  type RequestRecord,
} from './network-session.js'

export class NetworkManager {
  private readonly captures = new Map<number, CaptureSession>()

  constructor() {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      void this.onEvent(source as DebuggerTarget, method, isRecord(params) ? params : {})
    })
    chrome.debugger.onDetach.addListener((source, reason) => {
      const tabId = source.tabId
      if (tabId === undefined) return
      const capture = this.captures.get(tabId)
      if (!capture) return
      capture.active = false
      capture.detachReason = reason
    })
    chrome.tabs.onRemoved.addListener(tabId => {
      this.captures.delete(tabId)
    })
  }

  async start(payload: Record<string, unknown>): Promise<JsonValue> {
    const tabId = integerField(payload, 'tabId', { min: 0 }) ?? -1
    const captureBodies = booleanField(payload, 'captureBodies', true)
    const maxBodyBytes = integerField(payload, 'maxBodyBytes', {
      optional: true,
      min: 1024,
      max: MAX_BODY_BYTES,
    }) ?? DEFAULT_MAX_BODY_BYTES
    await assertTab(tabId)
    const existing = this.captures.get(tabId)
    if (existing?.active) return { started: true, tabId }
    const capture = createCaptureSession(tabId, captureBodies, maxBodyBytes)
    this.captures.set(tabId, capture)
    let attached = false
    try {
      await chrome.debugger.attach({ tabId }, '1.3')
      attached = true
      await this.enableTarget({ tabId })
    } catch (error) {
      capture.active = false
      if (attached) await chrome.debugger.detach({ tabId }).catch(() => undefined)
      throw new ExtensionError(
        'DEBUGGER_ATTACH_FAILED',
        'Could not attach Chrome debugger to the tab.',
        { cause: error instanceof Error ? error.message : String(error) },
      )
    }
    return { started: true, tabId }
  }

  async stop(payload: Record<string, unknown>): Promise<JsonValue> {
    const tabId = integerField(payload, 'tabId', { min: 0 }) ?? -1
    const capture = this.captures.get(tabId)
    if (capture?.active) {
      capture.active = false
      await chrome.debugger.detach({ tabId }).catch(() => undefined)
    }
    return { stopped: true, tabId }
  }

  list(payload: Record<string, unknown>): JsonValue {
    const tabId = integerField(payload, 'tabId', { min: 0 }) ?? -1
    const limit = integerField(payload, 'limit', { optional: true, min: 1, max: 500 }) ?? 100
    const urlPattern = stringField(payload, 'urlPattern', {
      optional: true,
      allowEmpty: true,
      maxLength: 2000,
    })
    const resourceTypes = parseResourceTypes(payload.resourceTypes)
    const capture = this.captures.get(tabId)
    const requests = (capture?.requests ?? [])
      .filter(request => !urlPattern || request.url.includes(urlPattern))
      .filter(request => !resourceTypes || resourceTypes.has(request.type))
      .slice(-limit)
      .map(request => requestSummary(request))
    return {
      capturing: capture?.active ?? false,
      ...(capture?.detachReason ? { detachReason: capture.detachReason } : {}),
      requests,
    }
  }

  body(payload: Record<string, unknown>): JsonValue {
    const tabId = integerField(payload, 'tabId', { min: 0 }) ?? -1
    const requestId = stringField(payload, 'requestId', { maxLength: 100 }) ?? ''
    const capture = this.captures.get(tabId)
    if (!capture) {
      throw new ExtensionError('NETWORK_NOT_CAPTURING', 'Network capture has not been started.')
    }
    const request = capture.requests.find(candidate => candidate.requestId === requestId)
    if (!request?.body) {
      throw new ExtensionError(
        'NETWORK_BODY_UNAVAILABLE',
        'Response body was unavailable, ineligible, or exceeded the capture limit.',
      )
    }
    return {
      requestId,
      body: request.body.body,
      base64Encoded: request.body.base64Encoded,
      mimeType: request.body.mimeType,
      truncated: request.body.truncated,
      redacted: true,
    }
  }

  private async onEvent(
    source: DebuggerTarget,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const tabId = source.tabId
    if (tabId === undefined) return
    const capture = this.captures.get(tabId)
    if (!capture?.active) return
    if (method === 'Target.attachedToTarget') {
      const sessionId = params.sessionId
      if (typeof sessionId === 'string') {
        await this.enableTarget({ tabId, sessionId }).catch(() => undefined)
      }
      return
    }
    if (method === 'Network.requestWillBeSent') this.onRequest(capture, source, params)
    if (method === 'Network.responseReceived') this.onResponse(capture, source, params)
    if (method === 'Network.loadingFailed') this.onFailed(capture, source, params)
    if (method === 'Network.loadingFinished') await this.onFinished(capture, source, params)
  }

  private onRequest(
    capture: CaptureSession,
    source: DebuggerTarget,
    params: Record<string, unknown>,
  ): void {
    const cdpRequestId = params.requestId
    const request = params.request
    if (typeof cdpRequestId !== 'string' || !isRecord(request)) return
    const sessionId = source.sessionId ?? 'root'
    const rawUrl = typeof request.url === 'string' ? request.url : ''
    const record: RequestRecord = {
      requestId: `n_${capture.nextRequestId.toString(36)}`,
      cdpRequestId,
      sessionId,
      url: redactUrl(rawUrl),
      method: typeof request.method === 'string' ? request.method : 'GET',
      type: typeof params.type === 'string' ? params.type : 'Other',
      startedAt: Date.now(),
      finished: false,
      failed: false,
      sensitiveUrl: isSensitiveNetworkUrl(rawUrl),
    }
    capture.nextRequestId += 1
    storeRequest(capture, record)
  }

  private onResponse(
    capture: CaptureSession,
    source: DebuggerTarget,
    params: Record<string, unknown>,
  ): void {
    const record = findRequest(capture, source, params)
    if (!record || !isRecord(params.response)) return
    const response = params.response
    if (typeof response.status === 'number') record.status = response.status
    if (typeof response.mimeType === 'string') record.mimeType = response.mimeType
    if (isRecord(response.headers)) redactHeaders(response.headers)
  }

  private onFailed(
    capture: CaptureSession,
    source: DebuggerTarget,
    params: Record<string, unknown>,
  ): void {
    const record = findRequest(capture, source, params)
    if (!record) return
    record.finished = true
    record.failed = true
    if (typeof params.errorText === 'string') record.error = params.errorText.slice(0, 500)
  }

  private async onFinished(
    capture: CaptureSession,
    source: DebuggerTarget,
    params: Record<string, unknown>,
  ): Promise<void> {
    const record = findRequest(capture, source, params)
    if (!record) return
    record.finished = true
    const encodedLength = typeof params.encodedDataLength === 'number'
      ? params.encodedDataLength
      : 0
    if (
      !capture.captureBodies
      || record.sensitiveUrl
      || !['XHR', 'Fetch'].includes(record.type)
      || !record.mimeType
      || !BODY_MIME.test(record.mimeType)
      || encodedLength > capture.maxBodyBytes
    ) return
    try {
      const result = await chrome.debugger.sendCommand(
        source,
        'Network.getResponseBody',
        { requestId: record.cdpRequestId },
      ) as { body?: unknown; base64Encoded?: unknown } | undefined
      if (typeof result?.body !== 'string') return
      const decoded = result.base64Encoded === true ? decodeBase64(result.body) : result.body
      const redacted = redactBody(decoded)
      const limited = truncateUtf8(redacted, capture.maxBodyBytes)
      storeResponseBody(capture, record, {
        body: limited.value,
        base64Encoded: false,
        mimeType: record.mimeType,
        truncated: limited.truncated,
      })
    } catch {
      // Chrome may evict, cache, or otherwise withhold individual response bodies.
    }
  }

  private async enableTarget(target: DebuggerTarget): Promise<void> {
    await chrome.debugger.sendCommand(target, 'Network.enable', {
      maxTotalBufferSize: 8 * 1024 * 1024,
      maxResourceBufferSize: MAX_BODY_BYTES,
      maxPostDataSize: 0,
    })
    await chrome.debugger.sendCommand(target, 'Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
      filter: [{ type: 'iframe', exclude: false }],
    })
  }
}

async function assertTab(tabId: number): Promise<void> {
  try {
    await chrome.tabs.get(tabId)
  } catch {
    throw new ExtensionError('TAB_NOT_FOUND', `Tab ${tabId} does not exist.`)
  }
}
