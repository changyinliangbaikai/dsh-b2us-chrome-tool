export const ARTIFACT_KINDS = [
  'screenshot',
  'network-body',
  'download',
  'trace',
  'other',
] as const

export type ArtifactKind = typeof ARTIFACT_KINDS[number]

/** Opaque, model-safe metadata for one host-owned browser artifact. */
export interface ArtifactRef {
  id: string
  kind: ArtifactKind
  mimeType: string
  byteLength: number
  suggestedName: string
}

/** A Browser Worker assigns a task-level purpose to an artifact it created. */
export interface BrowserArtifactClaim {
  artifactId: string
  purpose: string
}

export type ArtifactCollisionPolicy = 'error' | 'rename'

export interface ArtifactDestination {
  scope: 'session-cwd'
  relativePath?: string
}

/** Trusted delivery intent supplied by the parent, never inferred from page text. */
export interface ArtifactDeliverableRequest {
  purpose: string
  kind: ArtifactKind
  destination: ArtifactDestination
  collision: ArtifactCollisionPolicy
  required: boolean
}

export interface ResolvedArtifact extends ArtifactRef {
  purpose: string
}

export interface ArtifactDeliveryResult {
  purpose: string
  artifactId?: string
  required: boolean
  status: 'delivered' | 'failed'
  relativePath?: string
  path?: string
  errorCode?: string
  message?: string
}

export type ArtifactDeliveryStatus = 'not-requested' | 'completed' | 'partial' | 'failed'
