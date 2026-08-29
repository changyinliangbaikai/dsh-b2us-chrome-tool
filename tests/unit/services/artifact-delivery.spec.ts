import { mkdtemp, readFile, rm, symlink, unlink, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ArtifactRef } from '../../../src/domain/artifacts.js'
import {
  ArtifactDeliveryCoordinator,
  validatePortableRelativePath,
} from '../../../src/services/artifact-delivery.js'
import { ArtifactStore, type StoredArtifact } from '../../../src/services/artifact-store.js'

const roots: string[] = []
const options = { maxBytes: 4096, ttlMs: 60_000, networkBodyPreviewChars: 16 }

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), 'dsh-artifact-delivery-'))
  roots.push(value)
  return value
}

async function screenshot(
  store: ArtifactStore,
  owner = 'worker-1',
): Promise<ArtifactRef> {
  const value = await store.saveScreenshot({
    dataUrl: 'data:image/png;base64,AQIDBA==',
    format: 'png',
  }, owner) as unknown as { artifact: ArtifactRef }
  return value.artifact
}

describe('ArtifactDeliveryCoordinator', () => {
  it('resolves valid claims without exposing a host path when delivery was not requested', async () => {
    const base = await root()
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    const report = await new ArtifactDeliveryCoordinator(store).deliver(
      'worker-1',
      base,
      [
        { artifactId: artifact.id, purpose: 'evidence' },
        { artifactId: 'missing', purpose: 'ignored' },
      ],
      [],
    )
    expect(report).toEqual({
      status: 'not-requested',
      artifacts: [{ purpose: 'evidence', ...artifact }],
      deliveries: [],
    })
    expect(report.artifacts[0]).not.toHaveProperty('path')
  })

  it('delivers one artifact into a safe nested cwd path without removing the source', async () => {
    const base = await root()
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    await mkdir(join(base, 'results'))
    const report = await new ArtifactDeliveryCoordinator(store).deliver(
      'worker-1',
      base,
      [{ artifactId: artifact.id, purpose: 'check-in-proof' }],
      [{
        purpose: 'check-in-proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath: 'results/check-in.png' },
        collision: 'error',
        required: true,
      }],
      'parent-1',
    )
    expect(report.status).toBe('completed')
    expect(report.deliveries[0]).toMatchObject({
      status: 'delivered',
      relativePath: 'results/check-in.png',
      required: true,
    })
    await expect(readFile(join(base, 'results/check-in.png')))
      .resolves.toEqual(Buffer.from([1, 2, 3, 4]))
    const source = await store.resolveOwned(artifact.id, 'worker-1')
    await expect(readFile(source?.path ?? '')).resolves.toEqual(Buffer.from([1, 2, 3, 4]))

    const createdParent = await new ArtifactDeliveryCoordinator(store).deliver(
      'worker-1',
      base,
      [{ artifactId: artifact.id, purpose: 'second-proof' }],
      [{
        purpose: 'second-proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath: 'new-results/proof.png' },
        collision: 'error',
        required: true,
      }],
    )
    expect(createdParent.status).toBe('completed')

    const retried = await new ArtifactDeliveryCoordinator(store).deliverGranted(
      'parent-1',
      base,
      artifact.id,
      'retry-proof',
      { scope: 'session-cwd', relativePath: 'retry.png' },
      'error',
    )
    expect(retried).toMatchObject({
      status: 'delivered',
      relativePath: 'retry.png',
      required: true,
    })
    const denied = await new ArtifactDeliveryCoordinator(store).deliverGranted(
      'another-parent',
      base,
      artifact.id,
      'denied-proof',
      { scope: 'session-cwd' },
      'error',
    )
    expect(denied).toMatchObject({
      status: 'failed',
      errorCode: 'ARTIFACT_NOT_FOUND',
    })
    const unavailableCwd = await new ArtifactDeliveryCoordinator(store).deliverGranted(
      'parent-1',
      undefined,
      artifact.id,
      'retry-proof',
      { scope: 'session-cwd' },
      'error',
    )
    expect(unavailableCwd).toMatchObject({
      status: 'failed',
      errorCode: 'SESSION_CWD_UNAVAILABLE',
    })
  })

  it('never overwrites and can choose a safe numeric collision name', async () => {
    const base = await root()
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    await writeFile(join(base, 'proof.png'), 'user file')
    const coordinator = new ArtifactDeliveryCoordinator(store)
    const claim = [{ artifactId: artifact.id, purpose: 'proof' }]
    const request = {
      purpose: 'proof',
      kind: 'screenshot',
      destination: { scope: 'session-cwd', relativePath: 'proof.png' },
      collision: 'error',
      required: true,
    } as const

    const failed = await coordinator.deliver('worker-1', base, claim, [request])
    expect(failed).toMatchObject({
      status: 'failed',
      deliveries: [{ status: 'failed', errorCode: 'DESTINATION_EXISTS' }],
    })
    await expect(readFile(join(base, 'proof.png'), 'utf8')).resolves.toBe('user file')

    const renamed = await coordinator.deliver('worker-1', base, claim, [{
      ...request,
      collision: 'rename',
    }])
    expect(renamed).toMatchObject({
      status: 'completed',
      deliveries: [{ status: 'delivered', relativePath: 'proof-1.png' }],
    })
    await expect(readFile(join(base, 'proof-1.png')))
      .resolves.toEqual(Buffer.from([1, 2, 3, 4]))

    await writeFile(join(base, 'proof'), 'user file')
    const extensionless = await coordinator.deliver('worker-1', base, claim, [{
      ...request,
      destination: { scope: 'session-cwd', relativePath: 'proof' },
      collision: 'rename',
    }])
    expect(extensionless.deliveries[0]).toMatchObject({
      status: 'delivered',
      relativePath: 'proof-1',
    })
  })

  it('reports missing, ambiguous, and kind-mismatched claims independently', async () => {
    const base = await root()
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    const coordinator = new ArtifactDeliveryCoordinator(store)
    const requests = ['missing', 'ambiguous', 'wrong-kind'].map(purpose => ({
      purpose,
      kind: purpose === 'wrong-kind' ? 'network-body' as const : 'screenshot' as const,
      destination: { scope: 'session-cwd' as const },
      collision: 'error' as const,
      required: purpose !== 'ambiguous',
    }))
    const report = await coordinator.deliver('worker-1', base, [
      { artifactId: artifact.id, purpose: 'ambiguous' },
      { artifactId: artifact.id, purpose: 'ambiguous' },
      { artifactId: artifact.id, purpose: 'wrong-kind' },
      { artifactId: artifact.id, purpose: 'wrong-owner' },
    ], requests)
    expect(report.status).toBe('failed')
    expect(report.deliveries.map(item => item.errorCode)).toEqual([
      'ARTIFACT_NOT_FOUND',
      'AMBIGUOUS_ARTIFACT',
      'ARTIFACT_KIND_MISMATCH',
    ])
    expect(report.deliveries[1]?.required).toBe(false)
  })

  it('returns a partial delivery report when only some artifacts can be delivered', async () => {
    const base = await root()
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    const report = await new ArtifactDeliveryCoordinator(store).deliver(
      'worker-1',
      base,
      [{ artifactId: artifact.id, purpose: 'available' }],
      [
        {
          purpose: 'available',
          kind: 'screenshot',
          destination: { scope: 'session-cwd', relativePath: 'available.png' },
          collision: 'error',
          required: true,
        },
        {
          purpose: 'missing',
          kind: 'screenshot',
          destination: { scope: 'session-cwd', relativePath: 'missing.png' },
          collision: 'error',
          required: true,
        },
      ],
    )
    expect(report.status).toBe('partial')
  })

  it.each([
    undefined,
    '',
    '/path/that/does/not/exist',
  ])('fails every request when session cwd is unavailable (%s)', async (cwd) => {
    const base = await root()
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    const report = await new ArtifactDeliveryCoordinator(store).deliver(
      'worker-1',
      cwd,
      [{ artifactId: artifact.id, purpose: 'proof' }],
      [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
        collision: 'error',
        required: true,
      }],
    )
    expect(report).toMatchObject({
      status: 'failed',
      deliveries: [{ errorCode: 'SESSION_CWD_UNAVAILABLE' }],
    })
  })

  it('rejects a session cwd that resolves to an ordinary file', async () => {
    const base = await root()
    const cwd = join(base, 'cwd-file')
    await writeFile(cwd, 'not a directory')
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    const report = await new ArtifactDeliveryCoordinator(store).deliver(
      'worker-1',
      cwd,
      [{ artifactId: artifact.id, purpose: 'proof' }],
      [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
        collision: 'error',
        required: true,
      }],
    )
    expect(report.deliveries[0]).toMatchObject({
      errorCode: 'SESSION_CWD_UNAVAILABLE',
    })
  })

  it('rejects symlink and non-directory destination ancestors', async () => {
    const base = await root()
    const outside = await root()
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    const coordinator = new ArtifactDeliveryCoordinator(store)
    await symlink(outside, join(base, 'link'))
    await writeFile(join(base, 'ordinary-file'), 'not a directory')
    const request = (relativePath: string) => ({
      purpose: 'proof',
      kind: 'screenshot' as const,
      destination: { scope: 'session-cwd' as const, relativePath },
      collision: 'error' as const,
      required: true,
    })
    for (const relativePath of ['link/escape.png', 'ordinary-file/fail.png']) {
      const report = await coordinator.deliver(
        'worker-1',
        base,
        [{ artifactId: artifact.id, purpose: 'proof' }],
        [request(relativePath)],
      )
      expect(report.deliveries[0]).toMatchObject({
        status: 'failed',
        errorCode: 'UNSAFE_DESTINATION',
      })
    }
  })

  it('maps an unexpected copy failure to a content-free IO error', async () => {
    const base = await root()
    const missing = join(base, 'missing-source.png')
    const artifact: StoredArtifact = {
      id: '77b35f6e-5e62-4a96-8e11-d067477838d3',
      kind: 'screenshot',
      mimeType: 'image/png',
      byteLength: 4,
      suggestedName: 'proof.png',
      path: missing,
      owner: 'worker-1',
    }
    const fake = { resolveOwned: async () => artifact } as unknown as ArtifactStore
    const report = await new ArtifactDeliveryCoordinator(fake).deliver(
      'worker-1',
      base,
      [{ artifactId: artifact.id, purpose: 'proof' }],
      [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd' },
        collision: 'error',
        required: true,
      }],
    )
    expect(report.deliveries[0]).toMatchObject({
      errorCode: 'DELIVERY_IO_ERROR',
      message: expect.not.stringContaining(missing),
    })
  })

  it.each([
    `${'x'.repeat(300)}.png`,
    `${'x'.repeat(300)}/proof.png`,
  ])('maps local filename-limit failures without exposing filesystem details (%s)', async (relativePath) => {
    const base = await root()
    const store = new ArtifactStore(join(base, 'artifacts'), options)
    const artifact = await screenshot(store)
    const report = await new ArtifactDeliveryCoordinator(store).deliver(
      'worker-1',
      base,
      [{ artifactId: artifact.id, purpose: 'proof' }],
      [{
        purpose: 'proof',
        kind: 'screenshot',
        destination: { scope: 'session-cwd', relativePath },
        collision: 'error',
        required: true,
      }],
    )
    expect(report.deliveries[0]).toMatchObject({ errorCode: 'DELIVERY_IO_ERROR' })
  })
})

describe('validatePortableRelativePath', () => {
  it('accepts a simple or nested portable path', () => {
    expect(validatePortableRelativePath('proof.png')).toBe('proof.png')
    expect(validatePortableRelativePath('reports/2026/proof')).toBe('reports/2026/proof')
  })

  it.each([
    '',
    '/absolute.png',
    'C:/absolute.png',
    '../escape.png',
    './proof.png',
    'a/../proof.png',
    'a//proof.png',
    'a\\proof.png',
    'trailing.',
    'trailing ',
    'con.txt',
    'bad?.png',
    'x'.repeat(1025),
  ])('rejects unsafe portable path %s', value => {
    expect(() => validatePortableRelativePath(value)).toThrow('Artifact destination')
  })
})
