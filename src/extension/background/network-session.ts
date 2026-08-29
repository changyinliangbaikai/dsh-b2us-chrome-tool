import type { JsonValue } from '../../domain/json.js'
import { ExtensionError } from '../shared/errors.js'

export type DebuggerTarget = chrome.debugger.Debuggee & { sessionId?: string }

export interface StoredBody {
  body: string
  base64Encoded: boolean
  mimeType: string
  truncated: boolean
}

export interface RequestRecord {
  requestId: string
  cdpRequestId: string
  sessionId: string
  url: string
  method: string
  type: string
  startedAt: number
  status?: number
  mimeType?: string
  finished: boolean
  failed: boolean
  error?: string
  sensitiveUrl: boolean
  body?: StoredBody
}

export interface CaptureSession {
  tabId: number
  active: boolean
  captureBodies: boolean
  maxBodyBytes: number
  nextRequestId: number
  requests: RequestRecord[]
  byCdpKey: Map<string, RequestRecord>
  bodyBytes: number
  detachReason?: string
}

export const DEFAULT_MAX_BODY_BYTES = 512 * 1024
export const MAX_BODY_BYTES = 2 * 1024 * 1024
export const BODY_MIME = /(?:json|text|javascript|xml|graphql|x-www-form-urlencoded)/i
const MAX_REQUESTS = 500
const MAX_CAPTURE_BODY_BYTES = 8 * 1024 * 1024

export function createCaptureSession(
  tabId: number,
  captureBodies: boolean,
  maxBodyBytes: number,
): CaptureSession {
  return {
    tabId,
    active: true,
    captureBodies,
    maxBodyBytes,
    nextRequestId: 1,
    requests: [],
    byCdpKey: new Map(),
    bodyBytes: 0,
  }
}

export function storeRequest(capture: CaptureSession, record: RequestRecord): void {
  capture.requests.push(record)
  capture.byCdpKey.set(cdpKey(record.sessionId, record.cdpRequestId), record)
  while (capture.requests.length > MAX_REQUESTS) {
    const removed = capture.requests.shift()
    if (removed) {
      capture.byCdpKey.delete(cdpKey(removed.sessionId, removed.cdpRequestId))
      capture.bodyBytes -= storedBodyBytes(removed.body)
    }
  }
}

export function storeResponseBody(
  capture: CaptureSession,
  record: RequestRecord,
  body: StoredBody,
): void {
  capture.bodyBytes -= storedBodyBytes(record.body)
  record.body = body
  capture.bodyBytes += storedBodyBytes(body)
  for (const candidate of capture.requests) {
    if (capture.bodyBytes <= MAX_CAPTURE_BODY_BYTES) break
    if (!candidate.body || candidate === record) continue
    capture.bodyBytes -= storedBodyBytes(candidate.body)
    delete candidate.body
  }
}

export function findRequest(
  capture: CaptureSession,
  source: DebuggerTarget,
  params: Record<string, unknown>,
): RequestRecord | undefined {
  if (typeof params.requestId !== 'string') return undefined
  return capture.byCdpKey.get(cdpKey(source.sessionId ?? 'root', params.requestId))
}

export function requestSummary(request: RequestRecord): JsonValue {
  return {
    requestId: request.requestId,
    url: request.url,
    method: request.method,
    type: request.type,
    ...(request.status === undefined ? {} : { status: request.status }),
    ...(request.mimeType === undefined ? {} : { mimeType: request.mimeType }),
    startedAt: request.startedAt,
    finished: request.finished,
    failed: request.failed,
    ...(request.error === undefined ? {} : { error: request.error }),
    bodyAvailable: request.body !== undefined,
  }
}

export function parseResourceTypes(value: unknown): Set<string> | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
    throw new ExtensionError('INVALID_PAYLOAD', 'resourceTypes must be an array of strings.')
  }
  return new Set(value)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function decodeBase64(value: string): string {
  const binary = atob(value)
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export function truncateUtf8(value: string, maxBytes: number): { value: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(value)
  if (bytes.byteLength <= maxBytes) return { value, truncated: false }
  return {
    value: new TextDecoder().decode(bytes.slice(0, maxBytes)),
    truncated: true,
  }
}

function cdpKey(sessionId: string, requestId: string): string {
  return `${sessionId}:${requestId}`
}

function storedBodyBytes(body: StoredBody | undefined): number {
  return body ? new TextEncoder().encode(body.body).byteLength : 0
}
