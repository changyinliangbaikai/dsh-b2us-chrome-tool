import { randomUUID } from 'node:crypto'
import { constants, copyFile, link, lstat, mkdir, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, join, posix, relative, resolve, win32 } from 'node:path'
import type { ArtifactCollisionPolicy } from '../domain/artifacts.js'
import type { StoredArtifact } from './artifact-store.js'

export class ArtifactDeliveryError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

/** Portable validation prevents absolute paths, traversal, and cross-platform surprises. */
export function validatePortableRelativePath(value: string): string {
  if (
    value.length === 0
    || value.length > 1024
    || value.includes('\\')
    || posix.isAbsolute(value)
    || win32.isAbsolute(value)
  ) {
    throw new ArtifactDeliveryError('INVALID_DESTINATION', 'Artifact destination must be a portable relative path.')
  }
  const segments = value.split('/')
  for (const segment of segments) {
    if (
      segment.length === 0
      || segment === '.'
      || segment === '..'
      || segment.endsWith('.')
      || segment.endsWith(' ')
      || /[\u0000-\u001f<>:"|?*]/.test(segment)
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment)
    ) {
      throw new ArtifactDeliveryError('INVALID_DESTINATION', 'Artifact destination contains an unsafe path segment.')
    }
  }
  return segments.join('/')
}

export async function trustedArtifactCwd(value: string | undefined): Promise<string> {
  if (value === undefined || value.length === 0) {
    throw new ArtifactDeliveryError('SESSION_CWD_UNAVAILABLE', 'The initiating session has no working directory for artifact delivery.')
  }
  const cwd = await realpath(value).catch(() => undefined)
  if (cwd === undefined) {
    throw new ArtifactDeliveryError('SESSION_CWD_UNAVAILABLE', 'The initiating session working directory is unavailable.')
  }
  const metadata = await lstat(cwd)
  if (!metadata.isDirectory()) {
    throw new ArtifactDeliveryError('SESSION_CWD_UNAVAILABLE', 'The initiating session working directory is not a directory.')
  }
  return cwd
}

export async function copyArtifactToCwd(
  artifact: StoredArtifact,
  cwd: string,
  relativePath: string,
  collision: ArtifactCollisionPolicy,
): Promise<string> {
  const requested = resolve(cwd, relativePath)
  /* v8 ignore next 3 -- the public coordinator validates this before resolution. */
  if (!isInside(cwd, requested)) {
    throw new ArtifactDeliveryError('INVALID_DESTINATION', 'Artifact destination escaped the initiating session working directory.')
  }
  const parent = await safeParent(cwd, dirname(requested))
  const requestedName = basename(requested)
  for (let suffix = 0; suffix <= 1000; suffix += 1) {
    const name = suffix === 0 ? requestedName : renamed(requestedName, suffix)
    const target = join(parent, name)
    const temporary = join(parent, `.dsh-artifact-${randomUUID()}.tmp`)
    try {
      await copyFile(artifact.path, temporary, constants.COPYFILE_EXCL)
      try {
        await link(temporary, target)
        return target
      } catch (error) {
        if (errorCode(error) !== 'EEXIST' || collision === 'error') {
          if (errorCode(error) === 'EEXIST') {
            throw new ArtifactDeliveryError('DESTINATION_EXISTS', 'Artifact destination already exists; no file was overwritten.')
          }
          throw error
        }
      }
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }
  throw new ArtifactDeliveryError('DESTINATION_EXISTS', 'No collision-free artifact destination was available.')
}

export function artifactDeliveryFailure(error: unknown): { errorCode: string; message: string } {
  if (error instanceof ArtifactDeliveryError) {
    return { errorCode: error.code, message: error.message }
  }
  return {
    errorCode: 'DELIVERY_IO_ERROR',
    message: 'The trusted host could not deliver the artifact because of a local filesystem error.',
  }
}

async function safeParent(cwd: string, requestedParent: string): Promise<string> {
  const relativeParent = relative(cwd, requestedParent)
  const segments = relativeParent.length === 0 ? [] : relativeParent.split('/')
  let cursor = cwd
  for (const segment of segments) {
    cursor = join(cursor, segment)
    const metadata = await lstat(cursor).catch(error => {
      if (errorCode(error) === 'ENOENT') return undefined
      throw error
    })
    if (metadata === undefined) {
      await mkdir(cursor)
    } else if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new ArtifactDeliveryError('UNSAFE_DESTINATION', 'Artifact destination contains a symlink or non-directory ancestor.')
    }
  }
  const canonical = await realpath(cursor)
  /* v8 ignore next 3 -- checked ancestors cannot escape absent a filesystem race. */
  if (!isInside(cwd, canonical)) {
    throw new ArtifactDeliveryError('UNSAFE_DESTINATION', 'Artifact destination resolves outside the initiating session working directory.')
  }
  return canonical
}

function isInside(root: string, candidate: string): boolean {
  const difference = relative(root, candidate)
  return difference === '' || (!difference.startsWith('..') && !posix.isAbsolute(difference))
}

function renamed(filename: string, suffix: number): string {
  const dot = filename.lastIndexOf('.')
  return dot <= 0
    ? `${filename}-${suffix}`
    : `${filename.slice(0, dot)}-${suffix}${filename.slice(dot)}`
}

function errorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException).code)
}
