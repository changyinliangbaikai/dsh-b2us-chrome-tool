import { randomUUID } from 'node:crypto'
import type { BrowserTaskId } from '../browser-worker/state-store.js'
import { isRecord, type JsonValue } from '../domain/json.js'
import {
  LOCATOR_FORMATS,
  LOCATOR_LIMITATIONS,
  LOCATOR_STABILITIES,
  LOCATOR_STRATEGIES,
  type BrowserLocatorClaim,
  type LocatorFrame,
  type LocatorLimitation,
  type ResolvedLocator,
  type VerifiedLocatorBundle,
  type VerifiedLocatorCandidate,
} from '../domain/locators.js'

interface StoredLocator {
  owner: BrowserTaskId
  bundle: VerifiedLocatorBundle
}

/** Keeps verified selector text outside the isolated Browser Worker's model context. */
export class LocatorStore {
  readonly #records = new Map<string, StoredLocator>()

  capture(value: JsonValue, owner: BrowserTaskId | undefined): JsonValue {
    if (owner === undefined) {
      throw new TypeError('Locator capture requires an active Browser Worker task.')
    }
    const bundle = validateBundle(value)
    const id = randomUUID()
    this.#records.set(id, { owner, bundle })
    return {
      locator: {
        id,
        frameId: bundle.frame.frameId,
        scope: bundle.scope,
        formats: [...new Set(bundle.candidates.map(candidate => candidate.type))],
        candidateCount: bundle.candidates.length,
        shadowDepth: bundle.shadowPath?.length ?? 0,
      },
    }
  }

  resolveOwnedClaims(
    owner: BrowserTaskId,
    claims: readonly BrowserLocatorClaim[],
  ): ResolvedLocator[] {
    const resolved: ResolvedLocator[] = []
    const seen = new Set<string>()
    for (const claim of claims) {
      const key = `${claim.locatorId}\0${claim.purpose}`
      const stored = this.#records.get(claim.locatorId)
      if (seen.has(key) || stored?.owner !== owner) continue
      seen.add(key)
      resolved.push(structuredClone({
        id: claim.locatorId,
        purpose: claim.purpose,
        ...stored.bundle,
      }))
    }
    return resolved
  }

  releaseOwner(owner: BrowserTaskId): void {
    for (const [id, stored] of this.#records) {
      if (stored.owner === owner) this.#records.delete(id)
    }
  }
}

function validateBundle(value: JsonValue): VerifiedLocatorBundle {
  if (!isRecord(value) || !exactKeys(value, [
    'frame', 'scope', 'recommended', 'candidates', 'shadowPath', 'limitations',
  ])) invalid()
  const frame = validateFrame(value.frame)
  const scope = value.scope
  if (scope !== 'document' && scope !== 'shadow-root') invalid()
  if (!Array.isArray(value.candidates) || value.candidates.length < 1 || value.candidates.length > 8) {
    invalid()
  }
  const candidates = value.candidates.map(validateCandidate)
  const recommended = validateCandidate(value.recommended)
  if (!candidates.some(candidate => sameCandidate(candidate, recommended))) invalid()
  if (new Set(candidates.map(candidate => `${candidate.type}\0${candidate.value}`)).size !== candidates.length) {
    invalid()
  }
  const shadowPath = value.shadowPath === undefined
    ? undefined
    : validateShadowPath(value.shadowPath)
  if ((scope === 'document') === (shadowPath !== undefined)) invalid()
  if (scope === 'shadow-root' && candidates.some(candidate => candidate.type === 'xpath')) invalid()
  const limitations = validateLimitations(value.limitations)
  if (frame.isMainFrame === limitations.includes('FRAME_LOCAL_SELECTOR')) invalid()
  return {
    frame,
    scope,
    recommended,
    candidates,
    ...(shadowPath === undefined ? {} : { shadowPath }),
    limitations,
  }
}

function validateFrame(value: unknown): LocatorFrame {
  if (!isRecord(value) || !exactKeys(value, [
    'frameId', 'parentFrameId', 'url', 'origin', 'isMainFrame',
  ])) invalid()
  const { frameId, parentFrameId, isMainFrame } = value
  if (
    !Number.isSafeInteger(frameId) || (frameId as number) < 0
    || !Number.isSafeInteger(parentFrameId) || (parentFrameId as number) < -1
    || typeof isMainFrame !== 'boolean'
    || isMainFrame !== (frameId === 0 && parentFrameId === -1)
    || typeof value.url !== 'string'
    || typeof value.origin !== 'string'
  ) invalid()
  return {
    frameId: frameId as number,
    parentFrameId: parentFrameId as number,
    url: safeFrameUrl(value.url),
    origin: safeOrigin(value.origin),
    isMainFrame,
  }
}

function validateCandidate(value: unknown): VerifiedLocatorCandidate {
  if (!isRecord(value) || !exactKeys(value, [
    'type', 'value', 'matchCount', 'verified', 'stability', 'strategy',
  ])) invalid()
  if (
    !LOCATOR_FORMATS.includes(value.type as never)
    || typeof value.value !== 'string'
    || value.value.length < 1
    || value.value.length > 2048
    || /[\u0000-\u001f\u007f]/.test(value.value)
    || value.matchCount !== 1
    || value.verified !== true
    || !LOCATOR_STABILITIES.includes(value.stability as never)
    || !LOCATOR_STRATEGIES.includes(value.strategy as never)
  ) invalid()
  return value as unknown as VerifiedLocatorCandidate
}

function validateShadowPath(value: unknown): VerifiedLocatorCandidate[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) invalid()
  const path = value.map(validateCandidate)
  if (path.some(candidate => candidate.type !== 'css')) invalid()
  return path
}

function validateLimitations(value: unknown): LocatorLimitation[] {
  if (
    !Array.isArray(value)
    || value.length > LOCATOR_LIMITATIONS.length
    || !value.every(item => LOCATOR_LIMITATIONS.includes(item as never))
    || new Set(value).size !== value.length
  ) invalid()
  return value as LocatorLimitation[]
}

function safeFrameUrl(value: string): string {
  if (value.length === 0 || value.length > 20_000) invalid()
  let url: URL
  try {
    url = new URL(value)
  } catch {
    invalid()
  }
  if (!['http:', 'https:', 'about:'].includes(url.protocol)) invalid()
  url.username = ''
  url.password = ''
  for (const key of [...url.searchParams.keys()]) {
    if (/password|passwd|pwd|token|api[ _-]?key|secret|auth/i.test(key)) {
      url.searchParams.set(key, '[REDACTED]')
    }
  }
  return url.toString().slice(0, 2048)
}

function safeOrigin(value: string): string {
  if (value === 'null') return value
  try {
    return new URL(value).origin.slice(0, 2048)
  } catch {
    invalid()
  }
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key))
}

function sameCandidate(left: VerifiedLocatorCandidate, right: VerifiedLocatorCandidate): boolean {
  return left.type === right.type
    && left.value === right.value
    && left.stability === right.stability
    && left.strategy === right.strategy
}

function invalid(): never {
  throw new TypeError('Chrome extension returned an invalid verified locator bundle.')
}
