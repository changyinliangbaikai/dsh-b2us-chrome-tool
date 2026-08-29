import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ArtifactStore } from '../../../src/services/artifact-store.js'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-auto-chrome-artifacts-'))
  directories.push(directory)
  return directory
}

describe('ArtifactStore', () => {
  it('passes through responses that do not contain artifact payloads', async () => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, { maxBytes: 1024, ttlMs: 60_000, networkBodyPreviewChars: 16 })
    await expect(store.saveScreenshot('unchanged')).resolves.toBe('unchanged')
    await expect(store.saveScreenshot({ dataUrl: 7 } as never)).resolves.toEqual({ dataUrl: 7 })
    await expect(store.saveNetworkBody(null)).resolves.toBeNull()
    await expect(store.saveNetworkBody({ body: 7 } as never)).resolves.toEqual({ body: 7 })
    await expect(readdir(directory)).resolves.toEqual([])
  })

  it('persists screenshot bytes and removes the base64 payload from the result', async () => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, { maxBytes: 1024, ttlMs: 60_000, networkBodyPreviewChars: 16 })
    const result = await store.saveScreenshot({
      dataUrl: 'data:image/png;base64,AQIDBA==',
      format: 'png',
    }, 'worker-1') as {
      artifact: { id: string; kind: string; byteLength: number; suggestedName: string }
      dataUrl?: string
    }

    expect(result.dataUrl).toBeUndefined()
    expect(result.artifact.byteLength).toBe(4)
    expect(result.artifact).not.toHaveProperty('path')
    expect(result.artifact.kind).toBe('screenshot')
    const stored = await store.resolveOwned(result.artifact.id, 'worker-1')
    await expect(readFile(stored?.path ?? '')).resolves.toEqual(Buffer.from([1, 2, 3, 4]))
    expect(stored?.suggestedName).toBe(result.artifact.suggestedName)
  })

  it('uses JPEG metadata and ignores non-lossless response decorations', async () => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, { maxBytes: 1024, ttlMs: 60_000, networkBodyPreviewChars: 16 })
    const result = await store.saveScreenshot({
      dataUrl: 'data:image/jpeg;base64,AQI=',
      format: 'jpeg',
      invalid: Number.NaN,
    } as never, 'worker-1') as {
      artifact: { id: string; suggestedName: string; mimeType: string }
      invalid?: number
    }
    expect(result.artifact.suggestedName).toMatch(/\.jpg$/)
    expect(result.artifact.mimeType).toBe('image/jpeg')
    expect(result.invalid).toBeUndefined()
    expect((await store.resolveOwned(result.artifact.id, 'worker-1'))?.path).toMatch(/\.jpg$/)
  })

  it.each([
    'not-a-data-url',
    'data:;base64,AQ==',
    'data:image/png;base64,not valid!',
  ])('rejects malformed screenshot data URL %s', async dataUrl => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, { maxBytes: 1024, ttlMs: 60_000, networkBodyPreviewChars: 16 })
    await expect(store.saveScreenshot({ dataUrl, format: 'png' }))
      .rejects.toThrow('valid base64 data URL')
  })

  it('stores text and base64 network bodies with bounded safe extensions', async () => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, { maxBytes: 4096, ttlMs: 60_000, networkBodyPreviewChars: 16 })
    const text = await store.saveNetworkBody({
      body: '{"ok":true}', mimeType: ' Application/JSON ; charset=utf-8 ', base64Encoded: false,
    }, 'worker-1') as {
      artifact: { id: string; suggestedName: string; mimeType: string; byteLength: number }
      body?: string
      bodyPreview: string
      bodyTruncated: boolean
    }
    expect(text.artifact.suggestedName).toMatch(/\.json$/)
    expect(text.artifact.mimeType).toContain('Application/JSON')
    const textStored = await store.resolveOwned(text.artifact.id, 'worker-1')
    await expect(readFile(textStored?.path ?? '', 'utf8')).resolves.toBe('{"ok":true}')
    expect(text.body).toBeUndefined()
    expect(text.bodyPreview).toBe('{"ok":true}')
    expect(text.bodyTruncated).toBe(false)

    const binary = await store.saveNetworkBody({
      body: 'AQID', mimeType: 'application/x-custom', base64Encoded: true,
    }, 'worker-1') as {
      artifact: { id: string; suggestedName: string; byteLength: number }
      body?: string
      bodyPreview?: string
    }
    expect(binary.artifact.suggestedName).toMatch(/\.bin$/)
    expect(binary.artifact.byteLength).toBe(3)
    expect(binary.body).toBeUndefined()
    expect(binary.bodyPreview).toBeUndefined()
    const binaryStored = await store.resolveOwned(binary.artifact.id, 'worker-1')
    await expect(readFile(binaryStored?.path ?? '')).resolves.toEqual(Buffer.from([1, 2, 3]))

    const fallback = await store.saveNetworkBody({ body: 'plain', mimeType: '' }) as {
      artifact: { suggestedName: string; mimeType: string }
    }
    expect(fallback.artifact.suggestedName).toMatch(/\.bin$/)
    expect(fallback.artifact.mimeType).toBe('application/octet-stream')

    const blankButPresent = await store.saveNetworkBody({ body: 'plain', mimeType: ' ; ' }) as {
      artifact: { suggestedName: string }
    }
    expect(blankButPresent.artifact.suggestedName).toMatch(/\.bin$/)

    const invalidMime = await store.saveNetworkBody({ body: 'plain', mimeType: '💥' }) as {
      artifact: { mimeType: string }
    }
    expect(invalidMime.artifact.mimeType).toBe('application/octet-stream')
  })

  it('serializes concurrent writes and recovers its queue after a rejected write', async () => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, { maxBytes: 8, ttlMs: 60_000, networkBodyPreviewChars: 16 })
    await expect(store.saveScreenshot({
      dataUrl: 'data:image/png;base64,AQIDBAUGBwgJ', format: 'png',
    })).rejects.toThrow('exceeds the configured total quota')

    await Promise.all([
      store.saveScreenshot({ dataUrl: 'data:image/png;base64,AQ==', format: 'png' }),
      store.saveScreenshot({ dataUrl: 'data:image/png;base64,Ag==', format: 'png' }),
    ])
    expect((await readdir(directory)).filter(name => name.startsWith('screenshot-')))
      .toHaveLength(2)
  })

  it('evicts the oldest owned artifact to stay within the total quota', async () => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, { maxBytes: 7, ttlMs: 60_000, networkBodyPreviewChars: 16 })
    await store.saveScreenshot({ dataUrl: 'data:image/png;base64,AQIDBA==', format: 'png' })
    await new Promise<void>(resolve => setTimeout(resolve, 2))
    await store.saveScreenshot({ dataUrl: 'data:image/png;base64,BQYHCA==', format: 'png' })

    const owned = (await readdir(directory)).filter(name => name.startsWith('screenshot-'))
    expect(owned).toHaveLength(1)
  })

  it('removes expired owned artifacts without deleting unrelated files', async () => {
    const directory = await temporaryDirectory()
    const expired = join(directory, 'network-body-expired.txt')
    const unrelated = join(directory, 'keep-me.txt')
    await writeFile(expired, 'old')
    await writeFile(unrelated, 'user file')
    const old = new Date(Date.now() - 10_000)
    await utimes(expired, old, old)

    const store = new ArtifactStore(directory, { maxBytes: 1024, ttlMs: 1_000, networkBodyPreviewChars: 16 })
    await store.saveScreenshot({ dataUrl: 'data:image/png;base64,AQ==', format: 'png' })
    await expect(readdir(directory)).resolves.not.toContain('network-body-expired.txt')
    await expect(readFile(unrelated, 'utf8')).resolves.toBe('user file')
  })

  it('ignores directories and similarly named unowned entries during pruning', async () => {
    const directory = await temporaryDirectory()
    await mkdir(join(directory, 'screenshot-directory'))
    await writeFile(join(directory, 'prefix-screenshot-not-owned.txt'), 'keep')
    const store = new ArtifactStore(directory, { maxBytes: 1024, ttlMs: 60_000, networkBodyPreviewChars: 16 })
    await store.saveScreenshot({ dataUrl: 'data:image/png;base64,AQ==', format: 'png' })
    await expect(readdir(directory)).resolves.toEqual(expect.arrayContaining([
      'screenshot-directory',
      'prefix-screenshot-not-owned.txt',
    ]))
  })

  it('resolves artifacts only for their owner and rejects missing or tampered sources', async () => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, {
      maxBytes: 4096,
      ttlMs: 60_000,
      networkBodyPreviewChars: 16,
    })
    const save = async () => {
      const result = await store.saveScreenshot({
        dataUrl: 'data:image/png;base64,AQ==',
        format: 'png',
      }, 'worker-1') as { artifact: { id: string } }
      const stored = await store.resolveOwned(result.artifact.id, 'worker-1')
      if (stored === undefined) throw new Error('Missing test artifact.')
      return { id: result.artifact.id, path: stored.path }
    }

    const first = await save()
    await expect(store.resolveOwned(first.id, 'worker-2')).resolves.toBeUndefined()
    await expect(store.resolveOwned('missing', 'worker-1')).resolves.toBeUndefined()
    expect(store.grantOwned(first.id, 'worker-2', 'parent-1')).toBe(false)
    expect(store.grantOwned('missing', 'worker-1', 'parent-1')).toBe(false)
    expect(store.grantOwned(first.id, 'worker-1', 'parent-1')).toBe(true)
    expect(store.grantOwned(first.id, 'worker-1', 'parent-1')).toBe(true)
    await expect(store.resolveGranted(first.id, 'parent-2')).resolves.toBeUndefined()
    await expect(store.resolveGranted('missing', 'parent-1')).resolves.toBeUndefined()
    await expect(store.resolveGranted(first.id, 'parent-1')).resolves.toBeDefined()
    await writeFile(first.path, Buffer.from([1, 2]))
    await expect(store.resolveOwned(first.id, 'worker-1')).resolves.toBeUndefined()
    await expect(store.resolveGranted(first.id, 'parent-1')).resolves.toBeUndefined()

    const missing = await save()
    await unlink(missing.path)
    await expect(store.resolveOwned(missing.id, 'worker-1')).resolves.toBeUndefined()

    const linked = await save()
    const target = join(directory, 'target.png')
    await writeFile(target, Buffer.from([1]))
    await unlink(linked.path)
    await symlink(target, linked.path)
    await expect(store.resolveOwned(linked.id, 'worker-1')).resolves.toBeUndefined()

    const directorySource = await save()
    await unlink(directorySource.path)
    await mkdir(directorySource.path)
    await expect(store.resolveOwned(directorySource.id, 'worker-1')).resolves.toBeUndefined()
  })

  it('pins active-task artifacts against quota eviction until the owner is released', async () => {
    const directory = await temporaryDirectory()
    const store = new ArtifactStore(directory, {
      maxBytes: 7,
      ttlMs: 60_000,
      networkBodyPreviewChars: 16,
    })
    store.pinOwner('worker-1')
    const first = await store.saveScreenshot({
      dataUrl: 'data:image/png;base64,AQIDBA==',
      format: 'png',
    }, 'worker-1') as { artifact: { id: string } }
    expect(store.grantOwned(first.artifact.id, 'worker-1', 'parent-1')).toBe(true)
    await expect(store.saveScreenshot({
      dataUrl: 'data:image/png;base64,BQYHCA==',
      format: 'png',
    }, 'worker-2')).rejects.toThrow('occupied by active tasks')
    expect(await store.resolveOwned(first.artifact.id, 'worker-1')).toBeDefined()
    store.releaseOwner('worker-1')
    await expect(store.saveScreenshot({
      dataUrl: 'data:image/png;base64,BQYHCA==',
      format: 'png',
    }, 'worker-2')).resolves.toBeDefined()
    expect(await store.resolveOwned(first.artifact.id, 'worker-1')).toBeUndefined()
    expect(await store.resolveGranted(first.artifact.id, 'parent-1')).toBeUndefined()
  })
})
