import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { ExtensionDownloadArchive } from '../../../src/settings/extension-archive.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function fixture(version: unknown = '1.2.3'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-extension-archive-'))
  roots.push(root)
  await mkdir(join(root, 'nested'))
  await writeFile(join(root, 'manifest.json'), JSON.stringify({ manifest_version: 3, version }))
  await writeFile(join(root, 'background.js'), 'export {}\n')
  await writeFile(join(root, 'nested', 'asset.txt'), 'asset\n')
  return root
}

describe('downloadable Chrome extension archive', () => {
  it('creates and caches a ZIP with one selectable top-level extension directory', async () => {
    const subject = new ExtensionDownloadArchive(await fixture('1.2.3 beta'))
    const first = await subject.get()
    const second = await subject.get()
    expect(second).toBe(first)
    expect(first.filename).toBe('dsh-auto-chrome-extension-1.2.3-beta.zip')
    const files = unzipSync(first.bytes)
    expect(Object.keys(files).sort()).toEqual([
      'dsh-auto-chrome-extension-1.2.3-beta/background.js',
      'dsh-auto-chrome-extension-1.2.3-beta/manifest.json',
      'dsh-auto-chrome-extension-1.2.3-beta/nested/asset.txt',
    ])
    expect(new TextDecoder().decode(files['dsh-auto-chrome-extension-1.2.3-beta/nested/asset.txt']))
      .toBe('asset\n')
  })

  it('rejects an invalid manifest version and non-file archive entries', async () => {
    await expect(new ExtensionDownloadArchive(await fixture(1)).get())
      .rejects.toThrow('no valid version')

    const root = await fixture()
    await symlink(join(root, 'background.js'), join(root, 'linked.js'))
    await expect(new ExtensionDownloadArchive(root).get())
      .rejects.toThrow('Unsupported Chrome extension archive entry')
  })
})
