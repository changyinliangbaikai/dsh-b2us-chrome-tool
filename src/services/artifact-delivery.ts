import { relative } from 'node:path'
import type {
  ArtifactCollisionPolicy,
  ArtifactDeliverableRequest,
  ArtifactDeliveryResult,
  ArtifactDeliveryStatus,
  ArtifactDestination,
  BrowserArtifactClaim,
  ResolvedArtifact,
} from '../domain/artifacts.js'
import {
  artifactDeliveryFailure,
  copyArtifactToCwd,
  trustedArtifactCwd,
  validatePortableRelativePath,
} from './artifact-file-delivery.js'
import type { ArtifactStore, StoredArtifact } from './artifact-store.js'

export { validatePortableRelativePath } from './artifact-file-delivery.js'

export interface ArtifactDeliveryReport {
  status: ArtifactDeliveryStatus
  artifacts: ResolvedArtifact[]
  deliveries: ArtifactDeliveryResult[]
}

/** Copies Worker-created artifacts into a parent-approved, cwd-contained destination. */
export class ArtifactDeliveryCoordinator {
  constructor(private readonly artifacts: ArtifactStore) {}

  async deliver(
    owner: string,
    sessionCwd: string | undefined,
    claims: readonly BrowserArtifactClaim[],
    requests: readonly ArtifactDeliverableRequest[],
    grantee?: string,
  ): Promise<ArtifactDeliveryReport> {
    const resolvedClaims = await this.#resolveClaims(owner, claims, grantee)
    const artifacts = [...resolvedClaims.values()]
      .flatMap(items => items)
      .map(({ purpose, artifact }) => artifactForParent(purpose, artifact))

    if (requests.length === 0) {
      return { status: 'not-requested', artifacts, deliveries: [] }
    }

    let cwd: string
    try {
      cwd = await trustedArtifactCwd(sessionCwd)
    } catch (error) {
      const failure = artifactDeliveryFailure(error)
      return {
        status: 'failed',
        artifacts,
        deliveries: requests.map(request => ({
          purpose: request.purpose,
          required: request.required,
          status: 'failed',
          ...failure,
        })),
      }
    }

    const deliveries: ArtifactDeliveryResult[] = []
    for (const request of requests) {
      const candidates = resolvedClaims.get(request.purpose) ?? []
      if (candidates.length === 0) {
        deliveries.push({
          purpose: request.purpose,
          required: request.required,
          status: 'failed',
          errorCode: 'ARTIFACT_NOT_FOUND',
          message: 'The Browser Worker did not return a valid artifact for this purpose.',
        })
        continue
      }
      if (candidates.length !== 1) {
        deliveries.push({
          purpose: request.purpose,
          required: request.required,
          status: 'failed',
          errorCode: 'AMBIGUOUS_ARTIFACT',
          message: 'The Browser Worker returned more than one artifact for this purpose.',
        })
        continue
      }
      const candidate = candidates[0]
      /* v8 ignore next -- the length check above proves index 0 exists. */
      if (candidate === undefined) continue
      if (candidate.artifact.kind !== request.kind) {
        deliveries.push({
          purpose: request.purpose,
          artifactId: candidate.artifact.id,
          required: request.required,
          status: 'failed',
          errorCode: 'ARTIFACT_KIND_MISMATCH',
          message: `Expected a ${request.kind} artifact but received ${candidate.artifact.kind}.`,
        })
        continue
      }
      deliveries.push(await deliverOne(candidate.artifact, cwd, request))
    }
    const delivered = deliveries.filter(item => item.status === 'delivered').length
    return {
      status: delivered === deliveries.length
        ? 'completed'
        : delivered === 0
          ? 'failed'
          : 'partial',
      artifacts,
      deliveries,
    }
  }

  /** Retry only trusted host delivery for an artifact already granted to this parent. */
  async deliverGranted(
    grantee: string,
    sessionCwd: string | undefined,
    artifactId: string,
    purpose: string,
    destination: ArtifactDestination,
    collision: ArtifactCollisionPolicy,
  ): Promise<ArtifactDeliveryResult> {
    const artifact = await this.artifacts.resolveGranted(artifactId, grantee)
    if (artifact === undefined) {
      return {
        purpose,
        artifactId,
        required: true,
        status: 'failed',
        errorCode: 'ARTIFACT_NOT_FOUND',
        message: 'The artifact is unavailable or was not granted to this initiating session.',
      }
    }
    let cwd: string
    try {
      cwd = await trustedArtifactCwd(sessionCwd)
    } catch (error) {
      return failedDelivery(purpose, artifactId, error)
    }
    return deliverOne(artifact, cwd, {
      purpose,
      kind: artifact.kind,
      destination,
      collision,
      required: true,
    })
  }

  async #resolveClaims(
    owner: string,
    claims: readonly BrowserArtifactClaim[],
    grantee?: string,
  ): Promise<Map<string, Array<{ purpose: string; artifact: StoredArtifact }>>> {
    const resolved = new Map<string, Array<{ purpose: string; artifact: StoredArtifact }>>()
    for (const claim of claims) {
      const artifact = await this.artifacts.resolveOwned(claim.artifactId, owner)
      if (artifact === undefined) continue
      if (grantee !== undefined) this.artifacts.grantOwned(artifact.id, owner, grantee)
      const items = resolved.get(claim.purpose) ?? []
      items.push({ purpose: claim.purpose, artifact })
      resolved.set(claim.purpose, items)
    }
    return resolved
  }
}

async function deliverOne(
  artifact: StoredArtifact,
  cwd: string,
  request: ArtifactDeliverableRequest,
): Promise<ArtifactDeliveryResult> {
  try {
    const relativePath = validatePortableRelativePath(
      request.destination.relativePath ?? artifact.suggestedName,
    )
    const path = await copyArtifactToCwd(artifact, cwd, relativePath, request.collision)
    return {
      purpose: request.purpose,
      artifactId: artifact.id,
      required: request.required,
      status: 'delivered',
      relativePath: relative(cwd, path),
      path,
    }
  } catch (error) {
    return failedDelivery(request.purpose, artifact.id, error, request.required)
  }
}

function failedDelivery(
  purpose: string,
  artifactId: string,
  error: unknown,
  required = true,
): ArtifactDeliveryResult {
  return {
    purpose,
    artifactId,
    required,
    status: 'failed',
    ...artifactDeliveryFailure(error),
  }
}

function artifactForParent(purpose: string, artifact: StoredArtifact): ResolvedArtifact {
  return {
    purpose,
    id: artifact.id,
    kind: artifact.kind,
    mimeType: artifact.mimeType,
    byteLength: artifact.byteLength,
    suggestedName: artifact.suggestedName,
  }
}
