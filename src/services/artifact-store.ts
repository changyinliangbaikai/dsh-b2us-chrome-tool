import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type { ArtifactKind, ArtifactRef } from '../domain/artifacts.js'
import { isJsonValue, isRecord, type JsonValue } from '../domain/json.js'

export interface StoredArtifact extends ArtifactRef {
  /** Trusted host-only path. Never serialize this object into model context. */
  path: string
  owner?: string
}

export interface ArtifactStoreOptions {
  maxBytes: number
  ttlMs: number
  networkBodyPreviewChars: number
}

interface ExistingArtifact {
  path: string
  byteLength: number
  modifiedAt: number
  id?: string
  pinned: boolean
}

/** Persists browser payloads and exposes only opaque artifact references to models. */
export class ArtifactStore {
  readonly #directory: string
  readonly #options: ArtifactStoreOptions
  readonly #records = new Map<string, StoredArtifact>()
  readonly #grants = new Map<string, Set<string>>()
  readonly #pinnedOwners = new Set<string>()
  #writeTail = Promise.resolve()

  constructor(directory: string, options: ArtifactStoreOptions) {
    this.#directory = resolve(directory)
    this.#options = options
  }

  async saveScreenshot(value: JsonValue, owner?: string): Promise<JsonValue> {
    if (!isRecord(value) || typeof value.dataUrl !== 'string') return value
    const parsed = parseDataUrl(value.dataUrl)
    const format = value.format === 'jpeg' ? 'jpeg' : 'png'
    const artifact = await this.#write(
      'screenshot',
      'screenshot',
      format === 'jpeg' ? '.jpg' : '.png',
      parsed.mimeType,
      parsed.bytes,
      owner,
    )
    return copyWithout(value, ['dataUrl'], { artifact: artifactJson(artifact) })
  }

  async saveNetworkBody(value: JsonValue, owner?: string): Promise<JsonValue> {
    if (!isRecord(value) || typeof value.body !== 'string') return value
    const mimeType = normalizeMimeType(
      typeof value.mimeType === 'string' && value.mimeType.length > 0
        ? value.mimeType
        : 'application/octet-stream',
    )
    const base64Encoded = value.base64Encoded === true
    const bytes = base64Encoded ? Buffer.from(value.body, 'base64') : Buffer.from(value.body, 'utf8')
    const artifact = await this.#write(
      'network-body',
      'network-body',
      extensionForMime(mimeType),
      mimeType,
      bytes,
      owner,
    )
    const preview: Record<string, JsonValue> = base64Encoded
      ? {}
      : {
          bodyPreview: value.body.slice(0, this.#options.networkBodyPreviewChars),
          bodyTruncated: value.body.length > this.#options.networkBodyPreviewChars,
        }
    return copyWithout(value, ['body'], { ...preview, artifact: artifactJson(artifact) })
  }

  /** Prevent quota/TTL pruning from evicting artifacts while one Worker is active. */
  pinOwner(owner: string): void {
    this.#pinnedOwners.add(owner)
  }

  releaseOwner(owner: string): void {
    this.#pinnedOwners.delete(owner)
  }

  /** Resolve an opaque reference only for the Worker that created it. */
  async resolveOwned(id: string, owner: string): Promise<StoredArtifact | undefined> {
    const artifact = this.#records.get(id)
    if (artifact === undefined || artifact.owner !== owner) return undefined
    return this.#resolveRecord(id, artifact)
  }

  /** Grant the initiating session access to one verified Worker-owned artifact. */
  grantOwned(id: string, owner: string, grantee: string): boolean {
    const artifact = this.#records.get(id)
    if (artifact === undefined || artifact.owner !== owner) return false
    const grants = this.#grants.get(id) ?? new Set<string>()
    grants.add(grantee)
    this.#grants.set(id, grants)
    return true
  }

  /** Resolve a previously granted artifact for delivery-only retries. */
  async resolveGranted(id: string, grantee: string): Promise<StoredArtifact | undefined> {
    const artifact = this.#records.get(id)
    if (artifact === undefined || !this.#grants.get(id)?.has(grantee)) return undefined
    return this.#resolveRecord(id, artifact)
  }

  async #resolveRecord(id: string, artifact: StoredArtifact): Promise<StoredArtifact | undefined> {
    const metadata = await lstat(artifact.path).catch(() => undefined)
    if (
      metadata === undefined
      || metadata.isSymbolicLink()
      || !metadata.isFile()
      || metadata.size !== artifact.byteLength
    ) {
      this.#records.delete(id)
      this.#grants.delete(id)
      return undefined
    }
    return { ...artifact }
  }

  #write(
    prefix: string,
    kind: ArtifactKind,
    extension: string,
    mimeType: string,
    bytes: Buffer,
    owner?: string,
  ): Promise<StoredArtifact> {
    const operation = this.#writeTail.then(
      () => this.#writeExclusive(prefix, kind, extension, mimeType, bytes, owner),
    )
    this.#writeTail = operation.then(() => undefined, () => undefined)
    return operation
  }

  async #writeExclusive(
    prefix: string,
    kind: ArtifactKind,
    extension: string,
    mimeType: string,
    bytes: Buffer,
    owner?: string,
  ): Promise<StoredArtifact> {
    if (bytes.byteLength > this.#options.maxBytes) {
      throw new Error('Browser artifact exceeds the configured total quota.')
    }
    await mkdir(this.#directory, { recursive: true })
    await this.#prune(bytes.byteLength)
    const id = randomUUID()
    const createdAt = timestamp()
    const filename = `${prefix}-${createdAt}-${id}${extension}`
    const path = resolve(this.#directory, filename)
    await writeFile(path, bytes, { flag: 'wx' })
    const artifact: StoredArtifact = {
      id,
      kind,
      mimeType,
      byteLength: bytes.byteLength,
      suggestedName: `${prefix}-${createdAt}${extension}`,
      path,
      ...(owner === undefined ? {} : { owner }),
    }
    this.#records.set(id, artifact)
    return { ...artifact }
  }

  async #prune(incomingBytes: number): Promise<void> {
    const now = Date.now()
    const artifacts = await this.#listArtifacts()
    const retained: ExistingArtifact[] = []
    for (const artifact of artifacts) {
      if (!artifact.pinned && now - artifact.modifiedAt > this.#options.ttlMs) {
        await this.#remove(artifact)
      } else {
        retained.push(artifact)
      }
    }
    retained.sort((left, right) => left.modifiedAt - right.modifiedAt)
    let totalBytes = retained.reduce((total, artifact) => total + artifact.byteLength, 0)
    for (const artifact of retained) {
      if (totalBytes + incomingBytes <= this.#options.maxBytes) break
      if (artifact.pinned) continue
      await this.#remove(artifact)
      totalBytes -= artifact.byteLength
    }
    if (totalBytes + incomingBytes > this.#options.maxBytes) {
      throw new Error('Browser artifact quota is occupied by active tasks.')
    }
  }

  async #remove(artifact: ExistingArtifact): Promise<void> {
    await unlink(artifact.path).catch(
      /* v8 ignore next -- an owned file may disappear between stat and unlink. */
      () => undefined,
    )
    if (artifact.id !== undefined) this.#records.delete(artifact.id)
    if (artifact.id !== undefined) this.#grants.delete(artifact.id)
  }

  async #listArtifacts(): Promise<ExistingArtifact[]> {
    const entries = await readdir(this.#directory, { withFileTypes: true })
    const recordsByPath = new Map(
      [...this.#records.values()].map(artifact => [artifact.path, artifact] as const),
    )
    const artifacts: ExistingArtifact[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !/^(?:screenshot|network-body)-/.test(entry.name)) continue
      const path = resolve(this.#directory, entry.name)
      const metadata = await stat(path).catch(
        /* v8 ignore next -- a file can disappear after readdir. */
        () => undefined,
      )
      /* v8 ignore else -- undefined is only the documented readdir/stat race above. */
      if (metadata) {
        const record = recordsByPath.get(path)
        artifacts.push({
          path,
          byteLength: metadata.size,
          modifiedAt: metadata.mtimeMs,
          ...(record === undefined ? {} : { id: record.id }),
          pinned: record?.owner !== undefined && this.#pinnedOwners.has(record.owner),
        })
      }
    }
    return artifacts
  }
}

function parseDataUrl(dataUrl: string): { mimeType: string; bytes: Buffer } {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl)
  if (!match?.[1] || match[2] === undefined) {
    throw new Error('Screenshot response did not contain a valid base64 data URL.')
  }
  return { mimeType: normalizeMimeType(match[1]), bytes: Buffer.from(match[2], 'base64') }
}

function copyWithout(
  value: Record<string, unknown>,
  omitted: readonly string[],
  added: Record<string, JsonValue>,
): JsonValue {
  const result: Record<string, JsonValue> = { ...added }
  for (const [key, item] of Object.entries(value)) {
    if (!omitted.includes(key) && isJsonValue(item)) result[key] = item
  }
  return result
}

function artifactJson(artifact: StoredArtifact): JsonValue {
  return {
    id: artifact.id,
    kind: artifact.kind,
    mimeType: artifact.mimeType,
    byteLength: artifact.byteLength,
    suggestedName: basename(artifact.suggestedName),
  }
}

function normalizeMimeType(mimeType: string): string {
  const normalized = mimeType.trim().replace(/[^A-Za-z0-9!#$&^_.+*/;= -]/g, '')
  return normalized.slice(0, 200) || 'application/octet-stream'
}

function extensionForMime(mimeType: string): string {
  const bareMime = mimeType.split(';', 1)[0]?.trim().toLowerCase()
  const known: Record<string, string> = {
    'application/json': '.json',
    'application/pdf': '.pdf',
    'application/xml': '.xml',
    'image/gif': '.gif',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/svg+xml': '.svg',
    'text/css': '.css',
    'text/csv': '.csv',
    'text/html': '.html',
    'text/plain': '.txt',
    'text/xml': '.xml',
  }
  return (bareMime ? known[bareMime] : undefined) ?? '.bin'
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}
