import {
  validateJsonSchemaValue,
  valueSchemaSpecToJsonSchema,
  type ObjectValueSchemaSpec,
  type ObjectJsonSchema,
} from '@deepseek-ai/dsh-tools'
import type {
  ArtifactDeliveryResult,
  ArtifactDeliveryStatus,
  BrowserArtifactClaim,
  ResolvedArtifact,
} from '../domain/artifacts.js'
import type { BrowserLocatorClaim, ResolvedLocator } from '../domain/locators.js'
import {
  ARTIFACT_CLAIM_SPEC,
  DELIVERY_RESULT_SPEC,
  LOCATOR_CLAIM_SPEC,
  RESOLVED_ARTIFACT_SPEC,
  RESOLVED_LOCATOR_SPEC,
} from './output-specs.js'
export type BrowserWorkerStatus = 'completed' | 'needs_user_input' | 'blocked' | 'failed'
export type BrowserSideEffects = 'none' | 'possible' | 'confirmed'
export interface BrowserWorkerResult {
  status: BrowserWorkerStatus
  summary: string
  currentUrl?: string
  completedActions?: string[]
  needsUserDecision: boolean
  question?: string
  nextStep?: string
  artifacts?: BrowserArtifactClaim[]
  locatorClaims?: BrowserLocatorClaim[]
  sideEffects: BrowserSideEffects
  unmetRequirements?: string[]
}
export type BrowserDelegateStatus = BrowserWorkerStatus | 'partial'
export interface BrowserDelegateResult {
  status: BrowserDelegateStatus
  executionStatus: BrowserWorkerStatus
  deliveryStatus: ArtifactDeliveryStatus
  summary: string
  currentUrl?: string
  completedActions?: string[]
  needsUserDecision: boolean
  question?: string
  nextStep?: string
  artifacts?: ResolvedArtifact[]
  locators?: ResolvedLocator[]
  deliveries?: ArtifactDeliveryResult[]
  sideEffects: BrowserSideEffects
  unmetRequirements?: string[]
  retryable: boolean
  blockerCode?: string
}
export const BROWSER_WORKER_OUTPUT_SPEC = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: {
      type: 'string',
      enum: ['completed', 'needs_user_input', 'blocked', 'failed'],
      required: true,
    },
    summary: { type: 'string', required: true },
    currentUrl: { type: 'string' },
    completedActions: { type: 'array', items: { type: 'string' } },
    needsUserDecision: { type: 'boolean', required: true },
    question: { type: 'string' },
    nextStep: { type: 'string' },
    artifacts: { type: 'array', items: ARTIFACT_CLAIM_SPEC },
    locatorClaims: { type: 'array', items: LOCATOR_CLAIM_SPEC },
    sideEffects: {
      type: 'string',
      enum: ['none', 'possible', 'confirmed'],
    },
    unmetRequirements: { type: 'array', items: { type: 'string' } },
  },
} as const satisfies ObjectValueSchemaSpec

export const BROWSER_DELEGATE_OUTPUT_SPEC = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: {
      type: 'string',
      enum: ['completed', 'needs_user_input', 'blocked', 'failed', 'partial'],
      required: true,
    },
    executionStatus: {
      type: 'string',
      enum: ['completed', 'needs_user_input', 'blocked', 'failed'],
      required: true,
    },
    deliveryStatus: {
      type: 'string',
      enum: ['not-requested', 'completed', 'partial', 'failed'],
      required: true,
    },
    summary: { type: 'string', required: true },
    currentUrl: { type: 'string' },
    completedActions: { type: 'array', items: { type: 'string' } },
    needsUserDecision: { type: 'boolean', required: true },
    question: { type: 'string' },
    nextStep: { type: 'string' },
    artifacts: { type: 'array', items: RESOLVED_ARTIFACT_SPEC },
    locators: { type: 'array', items: RESOLVED_LOCATOR_SPEC },
    deliveries: { type: 'array', items: DELIVERY_RESULT_SPEC },
    sideEffects: {
      type: 'string',
      enum: ['none', 'possible', 'confirmed'],
      required: true,
    },
    unmetRequirements: { type: 'array', items: { type: 'string' } },
    retryable: { type: 'boolean', required: true },
    blockerCode: { type: 'string' },
  },
} as const satisfies ObjectValueSchemaSpec
export const BROWSER_WORKER_OUTPUT_SCHEMA = valueSchemaSpecToJsonSchema(
  BROWSER_WORKER_OUTPUT_SPEC,
) as ObjectJsonSchema
const MARKUP = /<!doctype\b|<\/?(?:html|head|body|script|style|iframe|form|input|button|div|span|a)\b/i
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const LABELED_SECRET = /\b(password|passwd|pwd|token|api[ _-]?key|secret)\b(\s*[:=]\s*)([^\s,;]+)/gi
const CHINESE_SECRET = /(密码|令牌|密钥)(\s*[:：=]\s*)([^\s，；]+)/g
const BEARER = /\bbearer\s+[A-Za-z0-9._~+\/-]+=*/gi
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
/**
 * Validate structure, then normalize model-authored text instead of discarding an
 * otherwise successful browser result because one field is slightly oversized.
 */
export function validateBrowserWorkerResult(
  value: unknown,
  maxBytes: number,
): BrowserWorkerResult {
  const violations = validateJsonSchemaValue(BROWSER_WORKER_OUTPUT_SCHEMA, value)
  if (violations.length > 0) {
    throw new TypeError(`Browser Worker structured schema violation: ${violations.join('; ')}`)
  }
  const source = value as Omit<BrowserWorkerResult, 'sideEffects'> & {
    sideEffects?: BrowserSideEffects
  }
  const completedActions = normalizeList(source.completedActions, 12, 200)
  const unmetRequirements = normalizeList(source.unmetRequirements, 12, 200)
  const question = normalizeOptional(source.question, 500)
  let status = source.status
  let needsUserDecision = source.needsUserDecision
  if (status === 'needs_user_input' && question === undefined) {
    status = 'blocked'
    needsUserDecision = false
  } else if (status === 'completed' && needsUserDecision) {
    status = question === undefined ? 'blocked' : 'needs_user_input'
    needsUserDecision = question !== undefined
  }
  if (status === 'completed' && unmetRequirements !== undefined) status = 'blocked'

  const currentUrl = normalizeUrl(source.currentUrl)
  const nextStep = normalizeOptional(source.nextStep, 500)
  const artifacts = normalizeClaims(source.artifacts)
  const locatorClaims = normalizeLocatorClaims(source.locatorClaims)

  const result: BrowserWorkerResult = {
    status,
    summary: normalizeText(source.summary, 1200) || 'Browser Worker returned no usable summary.',
    ...(currentUrl === undefined ? {} : { currentUrl }),
    ...(completedActions === undefined ? {} : { completedActions }),
    needsUserDecision,
    ...(question === undefined ? {} : { question }),
    ...(nextStep === undefined ? {} : { nextStep }),
    ...(artifacts === undefined ? {} : { artifacts }),
    ...(locatorClaims === undefined ? {} : { locatorClaims }),
    sideEffects: source.sideEffects ?? 'possible',
    ...(unmetRequirements === undefined ? {} : { unmetRequirements }),
  }
  return fitResultBudget(result, maxBytes)
}

function normalizeLocatorClaims(
  claims: readonly BrowserLocatorClaim[] | undefined,
): BrowserLocatorClaim[] | undefined {
  if (claims === undefined) return undefined
  const normalized = claims.slice(0, 16).flatMap((claim) => {
    const purpose = normalizeText(claim.purpose, 120)
    return UUID.test(claim.locatorId) && purpose.length > 0
      ? [{ locatorId: claim.locatorId, purpose }]
      : []
  })
  return normalized.length === 0 ? undefined : normalized
}

function normalizeClaims(
  claims: readonly BrowserArtifactClaim[] | undefined,
): BrowserArtifactClaim[] | undefined {
  if (claims === undefined) return undefined
  const normalized = claims.slice(0, 16).flatMap((claim) => {
    const purpose = normalizeText(claim.purpose, 120)
    return UUID.test(claim.artifactId) && purpose.length > 0
      ? [{ artifactId: claim.artifactId, purpose }]
      : []
  })
  return normalized.length === 0 ? undefined : normalized
}

function normalizeList(
  values: readonly string[] | undefined,
  limit: number,
  textLimit: number,
): string[] | undefined {
  if (values === undefined) return undefined
  const normalized = values.slice(0, limit)
    .map(value => normalizeText(value, textLimit))
    .filter(value => value.length > 0)
  return normalized.length === 0 ? undefined : normalized
}

function normalizeOptional(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined
  const normalized = normalizeText(value, max)
  return normalized.length === 0 ? undefined : normalized
}

function normalizeText(value: string, max: number): string {
  if (MARKUP.test(value)) return '[REDACTED_UNSAFE_CONTENT]'
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(LABELED_SECRET, '$1$2[REDACTED]')
    .replace(CHINESE_SECRET, '$1$2[REDACTED]')
    .replace(BEARER, 'Bearer [REDACTED]')
    .replace(EMAIL, '[REDACTED_EMAIL]')
    .trim()
    .slice(0, max)
}

function normalizeUrl(value: string | undefined): string | undefined {
  if (value === undefined || MARKUP.test(value)) return undefined
  const normalized = value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 2048)
  if (normalized.length === 0) return undefined
  try {
    const url = new URL(normalized)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    url.username = ''
    url.password = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/password|passwd|pwd|token|api[ _-]?key|secret|auth/i.test(key)) {
        url.searchParams.set(key, '[REDACTED]')
      }
    }
    return url.toString().slice(0, 2048)
  } catch {
    return undefined
  }
}

function fitResultBudget(result: BrowserWorkerResult, maxBytes: number): BrowserWorkerResult {
  if (bytesOf(result) <= maxBytes) return structuredClone(result)
  const compact: BrowserWorkerResult = {
    status: result.status,
    summary: result.summary.slice(0, 300),
    needsUserDecision: result.needsUserDecision,
    ...(result.question === undefined ? {} : { question: result.question.slice(0, 160) }),
    sideEffects: result.sideEffects,
    ...(result.unmetRequirements === undefined
      ? {}
      : { unmetRequirements: result.unmetRequirements.slice(0, 3).map(item => item.slice(0, 100)) }),
  }
  const acceptedArtifacts: BrowserArtifactClaim[] = []
  for (const artifact of result.artifacts ?? []) {
    const candidate = { ...compact, artifacts: [...acceptedArtifacts, artifact] }
    if (bytesOf(candidate) > maxBytes) break
    acceptedArtifacts.push(artifact)
  }
  if (acceptedArtifacts.length > 0) compact.artifacts = acceptedArtifacts
  const acceptedLocators: BrowserLocatorClaim[] = []
  for (const locator of result.locatorClaims ?? []) {
    const candidate = { ...compact, locatorClaims: [...acceptedLocators, locator] }
    if (bytesOf(candidate) > maxBytes) break
    acceptedLocators.push(locator)
  }
  if (acceptedLocators.length > 0) compact.locatorClaims = acceptedLocators
  if (bytesOf(compact) <= maxBytes) return compact
  const fallback: BrowserWorkerResult = {
    status: 'failed',
    summary: 'Browser Worker result exceeded its safe transfer budget.',
    needsUserDecision: false,
    sideEffects: result.sideEffects,
  }
  if (bytesOf(fallback) > maxBytes) {
    throw new TypeError('Browser Worker result byte budget is too small for a safe outcome.')
  }
  return fallback
}

function bytesOf(value: BrowserWorkerResult): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}
