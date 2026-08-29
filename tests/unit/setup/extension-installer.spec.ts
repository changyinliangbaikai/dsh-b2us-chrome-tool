import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ExtensionBundleInstaller,
  ExtensionInstallError,
  type ExtensionFileOps,
} from '../../../src/setup/extension-installer.js'

const roots: string[] = []
const fixedDate = () => new Date('2026-08-22T00:00:00.000Z')

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture(): Promise<{
  root: string
  source: string
  target: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-extension-installer-'))
  roots.push(root)
  const source = join(root, 'source')
  const target = join(root, 'installed', 'extension')
  await mkdir(join(source, 'nested'), { recursive: true })
  await writeFile(join(source, 'manifest.json'), JSON.stringify({
    manifest_version: 3,
    name: 'Fixture extension',
    version: '1.0.0',
  }))
  await writeFile(join(source, 'background.js'), 'export const version = 1\n')
  await writeFile(join(source, 'nested', 'content.js'), 'void 0\n')
  return { root, source, target }
}

function fileOps(overrides: Partial<ExtensionFileOps> = {}): ExtensionFileOps {
  return {
    copyFile,
    lstat,
    mkdir,
    mkdtemp,
    readFile: path => readFile(path),
    readdir: path => readdir(path, { withFileTypes: true }),
    rename,
    rm,
    writeFile,
    ...overrides,
  }
}

function installer(
  source: string,
  target: string,
  overrides: Partial<ExtensionFileOps> = {},
): ExtensionBundleInstaller {
  return new ExtensionBundleInstaller(source, target, fileOps(overrides), fixedDate, () => 'fixed-id')
}

describe('extension bundle inspection and preparation', () => {
  it('prepares a missing bundle, writes a receipt, and is idempotent', async () => {
    const { source, target } = await fixture()
    const subject = installer(source, target)

    await expect(subject.inspect()).resolves.toMatchObject({
      state: 'missing',
      extensionVersion: '1.0.0',
      installPath: target,
    })
    const first = await subject.install(new AbortController().signal)
    expect(first).toMatchObject({ state: 'prepared', changed: true })
    expect(JSON.parse(String(await readFile(join(target, '.dsh-auto-chrome-tool.json')))))
      .toMatchObject({
        schemaVersion: 1,
        packageName: 'dsh-auto-chrome-tool',
        extensionVersion: '1.0.0',
        installedAt: '2026-08-22T00:00:00.000Z',
      })
    await expect(subject.inspect()).resolves.toMatchObject({ state: 'prepared' })
    await expect(subject.install(new AbortController().signal))
      .resolves.toMatchObject({ state: 'prepared', changed: false })
  })

  it('atomically replaces an owned older bundle and removes its backup', async () => {
    const { root, source, target } = await fixture()
    const subject = installer(source, target)
    await subject.install(new AbortController().signal)

    await writeFile(join(source, 'manifest.json'), JSON.stringify({
      manifest_version: 3,
      name: 'Fixture extension',
      version: '2.0.0',
    }))
    await writeFile(join(source, 'background.js'), 'export const version = 2\n')
    await expect(subject.inspect()).resolves.toMatchObject({ state: 'update-required' })
    await expect(subject.install(new AbortController().signal)).resolves.toMatchObject({
      state: 'prepared',
      extensionVersion: '2.0.0',
      changed: true,
    })
    expect(await readdir(join(root, 'installed'))).toEqual(['extension'])
    expect(String(await readFile(join(target, 'background.js')))).toContain('version = 2')
  })

  it('blocks unowned files, unowned directories, and modified owned directories', async () => {
    const first = await fixture()
    await mkdir(join(first.root, 'installed'), { recursive: true })
    await writeFile(first.target, 'not a directory')
    await expect(installer(first.source, first.target).inspect())
      .resolves.toMatchObject({ state: 'unowned' })
    await expect(installer(first.source, first.target).install(new AbortController().signal))
      .rejects.toMatchObject({ code: 'INSTALL_DIR_UNOWNED' })

    const second = await fixture()
    await mkdir(second.target, { recursive: true })
    await expect(installer(second.source, second.target).inspect())
      .resolves.toMatchObject({ state: 'unowned' })

    const third = await fixture()
    const owned = installer(third.source, third.target)
    await owned.install(new AbortController().signal)
    await writeFile(join(third.target, 'background.js'), 'tampered\n')
    await expect(owned.inspect()).resolves.toMatchObject({ state: 'tampered' })
    await expect(owned.install(new AbortController().signal))
      .rejects.toMatchObject({ code: 'INSTALL_DIR_TAMPERED' })
  })

  it('rejects unsafe targets and every invalid manifest class', async () => {
    const { root, source } = await fixture()
    expect(() => installer(source, source)).toThrowError(ExtensionInstallError)
    expect(() => installer(source, '/')).toThrowError(ExtensionInstallError)

    const cases: unknown[] = [
      'not json',
      [],
      { manifest_version: 2, name: 'x', version: '1' },
      { manifest_version: 3, name: '', version: '1' },
      { manifest_version: 3, name: 'x', version: '' },
    ]
    for (const [index, manifest] of cases.entries()) {
      const candidate = join(root, `invalid-${index}`)
      await mkdir(candidate)
      await writeFile(join(candidate, 'manifest.json'),
        typeof manifest === 'string' ? manifest : JSON.stringify(manifest))
      await expect(installer(candidate, join(root, `target-${index}`)).inspect())
        .rejects.toMatchObject({ code: 'BUNDLE_INVALID' })
    }
  })

  it('rejects unsupported source entries and treats unsupported installed entries as tampering', async () => {
    const first = await fixture()
    await symlink(join(first.source, 'background.js'), join(first.source, 'linked.js'))
    await expect(installer(first.source, first.target).inspect())
      .rejects.toMatchObject({ code: 'BUNDLE_INVALID' })

    const second = await fixture()
    const owned = installer(second.source, second.target)
    await owned.install(new AbortController().signal)
    await symlink(join(second.target, 'background.js'), join(second.target, 'linked.js'))
    await expect(owned.inspect()).resolves.toMatchObject({ state: 'tampered' })
  })

  it('treats malformed or foreign receipts as unowned', async () => {
    const variants: unknown[] = [
      'not json',
      [],
      { schemaVersion: 2, packageName: 'dsh-auto-chrome-tool' },
      { schemaVersion: 1, packageName: 'foreign' },
      {
        schemaVersion: 1,
        packageName: 'dsh-auto-chrome-tool',
        bundleHash: 7,
        extensionVersion: '1',
        installedAt: 'now',
      },
      {
        schemaVersion: 1,
        packageName: 'dsh-auto-chrome-tool',
        bundleHash: 'hash',
        extensionVersion: 1,
        installedAt: 'now',
      },
      {
        schemaVersion: 1,
        packageName: 'dsh-auto-chrome-tool',
        bundleHash: 'hash',
        extensionVersion: '1',
        installedAt: 7,
      },
    ]
    for (const [index, receipt] of variants.entries()) {
      const { root, source, target } = await fixture()
      const candidate = `${target}-${index}`
      await mkdir(candidate, { recursive: true })
      await writeFile(join(candidate, '.dsh-auto-chrome-tool.json'),
        typeof receipt === 'string' ? receipt : JSON.stringify(receipt))
      await expect(installer(source, candidate).inspect())
        .resolves.toMatchObject({ state: 'unowned', installPath: candidate })
      expect(root).toBeTypeOf('string')
    }
  })

  it('propagates destination metadata errors other than not-found', async () => {
    const { source, target } = await fixture()
    const error = Object.assign(new Error('denied'), { code: 'EACCES' })
    await expect(installer(source, target, { lstat: async () => { throw error } }).inspect())
      .rejects.toBe(error)
  })

  it('cancels before work and after staging without replacing the target', async () => {
    const first = await fixture()
    const before = new AbortController()
    before.abort()
    await expect(installer(first.source, first.target).install(before.signal))
      .rejects.toMatchObject({ name: 'AbortError' })

    const second = await fixture()
    const after = new AbortController()
    const ops = fileOps({
      async writeFile(path, value) {
        await writeFile(path, value)
        after.abort()
      },
    })
    await expect(new ExtensionBundleInstaller(
      second.source,
      second.target,
      ops,
      fixedDate,
      () => 'fixed-id',
    ).install(after.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(lstat(second.target)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rolls back a failed update and reports a failed rollback', async () => {
    const first = await fixture()
    const initial = installer(first.source, first.target)
    await initial.install(new AbortController().signal)
    await writeFile(join(first.source, 'background.js'), 'version two\n')
    let renameCalls = 0
    const update = installer(first.source, first.target, {
      async rename(from, to) {
        renameCalls += 1
        if (renameCalls === 2) throw new Error('swap failed')
        await rename(from, to)
      },
    })
    await expect(update.install(new AbortController().signal)).rejects.toThrow('swap failed')
    expect(String(await readFile(join(first.target, 'background.js')))).toContain('version = 1')

    const second = await fixture()
    await installer(second.source, second.target).install(new AbortController().signal)
    await writeFile(join(second.source, 'background.js'), 'version two\n')
    let failedCalls = 0
    const broken = installer(second.source, second.target, {
      async rename(from, to) {
        failedCalls += 1
        if (failedCalls >= 2) throw new Error('rename failed')
        await rename(from, to)
      },
    })
    await expect(broken.install(new AbortController().signal))
      .rejects.toMatchObject({ code: 'INSTALL_ROLLBACK_FAILED' })
  })

  it('returns a retained backup warning when post-update cleanup fails', async () => {
    const { source, target } = await fixture()
    await installer(source, target).install(new AbortController().signal)
    await writeFile(join(source, 'background.js'), 'version two\n')
    const updated = installer(source, target, {
      async rm(path, options) {
        if (path.includes('.backup-')) throw new Error('cleanup failed')
        await rm(path, options)
      },
    })
    await expect(updated.install(new AbortController().signal)).resolves.toMatchObject({
      changed: true,
      retainedBackupPath: `${target}.backup-fixed-id`,
    })
  })

  it('cleans a partial staging directory when copying fails', async () => {
    const { root, source, target } = await fixture()
    const broken = installer(source, target, {
      copyFile: async () => { throw new Error('copy failed') },
    })
    await expect(broken.install(new AbortController().signal)).rejects.toThrow('copy failed')
    expect((await readdir(join(root, 'installed'))).filter(name => name.includes('.stage-'))).toEqual([])
  })
})
