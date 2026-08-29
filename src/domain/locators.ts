export const LOCATOR_FORMATS = ['css', 'xpath'] as const
export const LOCATOR_STABILITIES = ['high', 'medium', 'low'] as const
export const LOCATOR_STRATEGIES = [
  'id',
  'test-attribute',
  'name',
  'aria-label',
  'class',
  'structural',
] as const
export const LOCATOR_LIMITATIONS = [
  'FRAME_LOCAL_SELECTOR',
  'XPATH_UNAVAILABLE_IN_SHADOW_ROOT',
] as const

export type LocatorFormat = typeof LOCATOR_FORMATS[number]
export type LocatorStability = typeof LOCATOR_STABILITIES[number]
export type LocatorStrategy = typeof LOCATOR_STRATEGIES[number]
export type LocatorLimitation = typeof LOCATOR_LIMITATIONS[number]

export interface VerifiedLocatorCandidate {
  type: LocatorFormat
  value: string
  matchCount: 1
  verified: true
  stability: LocatorStability
  strategy: LocatorStrategy
}

export interface LocatorFrame {
  frameId: number
  parentFrameId: number
  url: string
  origin: string
  isMainFrame: boolean
}

/** A selector bundle verified against one live DOM document by the extension. */
export interface VerifiedLocatorBundle {
  frame: LocatorFrame
  scope: 'document' | 'shadow-root'
  recommended: VerifiedLocatorCandidate
  candidates: VerifiedLocatorCandidate[]
  shadowPath?: VerifiedLocatorCandidate[]
  limitations: LocatorLimitation[]
}

/** Opaque model-authored claim; the selector text never passes through the Worker. */
export interface BrowserLocatorClaim {
  locatorId: string
  purpose: string
}

/** Trusted parent-facing locator reconstructed from a host-owned claim. */
export interface ResolvedLocator extends VerifiedLocatorBundle {
  id: string
  purpose: string
}
