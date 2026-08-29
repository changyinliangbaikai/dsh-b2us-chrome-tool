import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import type { ExtensionArchivePayload } from './types.js'

interface ExtensionManifest {
  version: string
}

/** Lazily builds one ZIP whose top-level directory can be selected in Chrome. */
export class ExtensionDownloadArchive {
  private cached: Promise<ExtensionArchivePayload> | undefined

  constructor(private readonly sourceDir: string) {}

  get(): Promise<ExtensionArchivePayload> {
    this.cached ??= this.build()
    return this.cached
  }

  private async build(): Promise<ExtensionArchivePayload> {
    const manifest = JSON.parse(
      String(await readFile(join(this.sourceDir, 'manifest.json'))),
    ) as Partial<ExtensionManifest>
    if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
      throw new Error('The packaged Chrome extension has no valid version.')
    }
    const safeVersion = manifest.version.replace(/[^0-9A-Za-z._-]/g, '-')
    const root = `dsh-auto-chrome-extension-${safeVersion}`
    const files = await collectFiles(this.sourceDir)
    const entries: Record<string, Uint8Array> = {}
    for (const relativePath of files) {
      entries[`${root}/${relativePath}`] = await readFile(join(this.sourceDir, relativePath))
    }
    return {
      bytes: zipSync(entries, { level: 6 }),
      filename: `${root}.zip`,
    }
  }
}

async function collectFiles(root: string): Promise<string[]> {
  const files: string[] = []
  const pending = ['']
  while (pending.length > 0) {
    const relativeDirectory = pending.shift() as string
    const entries = await readdir(join(root, relativeDirectory), { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const relativePath = join(relativeDirectory, entry.name)
      if (entry.isDirectory()) {
        pending.push(relativePath)
      } else if (entry.isFile()) {
        files.push(relativePath)
      } else {
        throw new Error(`Unsupported Chrome extension archive entry: ${relativePath}`)
      }
    }
  }
  return files.sort()
}
