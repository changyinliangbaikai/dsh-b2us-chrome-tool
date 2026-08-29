import { createHash, randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import type { Dirent, Stats } from 'node:fs'
import { basename, dirname, join, parse, resolve } from 'node:path'
import type { ExtensionInspection, ExtensionInspectionState } from './types.js'

const RECEIPT_FILE = '.dsh-auto-chrome-tool.json'
const RECEIPT_SCHEMA = 1
const PACKAGE_NAME = 'dsh-auto-chrome-tool'

interface BundleMetadata {
  bundleHash: string
  extensionVersion: string
  files: string[]
}

interface InstallReceipt {
  schemaVersion: number
  packageName: string
  bundleHash: string
  extensionVersion: string
  installedAt: string
}

export interface ExtensionInstallResult extends ExtensionInspection {
  changed: boolean
  retainedBackupPath?: string
}

export interface ExtensionFileOps {
  copyFile(source: string, destination: string): Promise<void>
  lstat(path: string): Promise<Stats>
  mkdir(path: string, options: { recursive: true }): Promise<unknown>
  mkdtemp(prefix: string): Promise<string>
  readFile(path: string): Promise<Buffer>
  readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>
  rename(source: string, destination: string): Promise<void>
  rm(path: string, options: { recursive: true; force: true }): Promise<void>
  writeFile(path: string, value: string): Promise<void>
}

const nodeFileOps: ExtensionFileOps = {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile: path => readFile(path),
  readdir: path => readdir(path, { withFileTypes: true }),
  rename,
  rm,
  writeFile,
}

export class ExtensionInstallError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'ExtensionInstallError'
  }
}

export class ExtensionBundleInstaller {
  readonly sourceDir: string
  readonly installDir: string

  constructor(
    sourceDir: string,
    installDir: string,
    private readonly files: ExtensionFileOps = nodeFileOps,
    private readonly now: () => Date = () => new Date(),
    private readonly uniqueId: () => string = randomUUID,
  ) {
    this.sourceDir = resolve(sourceDir)
    this.installDir = resolve(installDir)
    assertSafeTarget(this.sourceDir, this.installDir)
  }

  async inspect(): Promise<ExtensionInspection> {
    const bundle = await this.readBundle()
    const state = await this.inspectDestination(bundle)
    return this.asInspection(state, bundle)
  }

  async install(signal: AbortSignal): Promise<ExtensionInstallResult> {
    throwIfAborted(signal)
    const bundle = await this.readBundle()
    const state = await this.inspectDestination(bundle)
    if (state === 'unowned') {
      throw new ExtensionInstallError(
        'INSTALL_DIR_UNOWNED',
        `Refusing to overwrite an unowned extension directory: ${this.installDir}`,
      )
    }
    if (state === 'tampered') {
      throw new ExtensionInstallError(
        'INSTALL_DIR_TAMPERED',
        `Refusing to overwrite a modified extension directory: ${this.installDir}`,
      )
    }
    if (state === 'prepared') return { ...this.asInspection(state, bundle), changed: false }

    const parent = dirname(this.installDir)
    await this.files.mkdir(parent, { recursive: true })
    const stage = await this.files.mkdtemp(join(parent, `.${basename(this.installDir)}.stage-`))
    try {
      await this.copyBundle(bundle.files, stage)
      await this.writeReceipt(stage, bundle)
      throwIfAborted(signal)
      const retainedBackupPath = await this.swapStage(stage, state)
      return {
        ...this.asInspection('prepared', bundle),
        changed: true,
        ...(retainedBackupPath ? { retainedBackupPath } : {}),
      }
    } catch (error) {
      await this.files.rm(stage, { recursive: true, force: true })
      throw error
    }
  }

  private async readBundle(): Promise<BundleMetadata> {
    let manifest: unknown
    try {
      manifest = JSON.parse(String(await this.files.readFile(join(this.sourceDir, 'manifest.json'))))
    } catch {
      throw new ExtensionInstallError('BUNDLE_INVALID', 'The packaged extension manifest is missing or invalid.')
    }
    if (!isRecord(manifest) || manifest.manifest_version !== 3) {
      throw new ExtensionInstallError('BUNDLE_INVALID', 'The packaged extension must use Manifest V3.')
    }
    if (typeof manifest.name !== 'string' || manifest.name.length === 0) {
      throw new ExtensionInstallError('BUNDLE_INVALID', 'The packaged extension name is invalid.')
    }
    if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
      throw new ExtensionInstallError('BUNDLE_INVALID', 'The packaged extension version is invalid.')
    }
    const fingerprint = await this.fingerprint(this.sourceDir, false)
    return {
      bundleHash: fingerprint.bundleHash,
      extensionVersion: manifest.version,
      files: fingerprint.files,
    }
  }

  private async inspectDestination(bundle: BundleMetadata): Promise<ExtensionInspectionState> {
    const metadata = await optionalLstat(this.files, this.installDir)
    if (!metadata) return 'missing'
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) return 'unowned'
    const receipt = await this.readReceipt()
    if (!receipt) return 'unowned'
    let installedHash: string
    try {
      installedHash = (await this.fingerprint(this.installDir, true)).bundleHash
    } catch {
      return 'tampered'
    }
    if (installedHash !== receipt.bundleHash) return 'tampered'
    return receipt.bundleHash === bundle.bundleHash ? 'prepared' : 'update-required'
  }

  private async readReceipt(): Promise<InstallReceipt | undefined> {
    let value: unknown
    try {
      value = JSON.parse(String(await this.files.readFile(join(this.installDir, RECEIPT_FILE))))
    } catch {
      return undefined
    }
    if (!isRecord(value)) return undefined
    if (value.schemaVersion !== RECEIPT_SCHEMA || value.packageName !== PACKAGE_NAME) return undefined
    if (typeof value.bundleHash !== 'string' || typeof value.extensionVersion !== 'string') return undefined
    if (typeof value.installedAt !== 'string') return undefined
    return value as unknown as InstallReceipt
  }

  private async fingerprint(root: string, excludeReceipt: boolean): Promise<{
    bundleHash: string
    files: string[]
  }> {
    const hash = createHash('sha256')
    const files: string[] = []
    const directories = ['']
    while (directories.length > 0) {
      const relativeDirectory = directories.shift() as string
      const entries = await this.files.readdir(join(root, relativeDirectory), { withFileTypes: true })
      entries.sort((left, right) => left.name.localeCompare(right.name))
      for (const entry of entries) {
        const relativePath = join(relativeDirectory, entry.name)
        if (excludeReceipt && relativePath === RECEIPT_FILE) continue
        if (entry.isDirectory()) {
          directories.push(relativePath)
          continue
        }
        if (!entry.isFile()) {
          throw new ExtensionInstallError('BUNDLE_INVALID', `Unsupported extension entry: ${relativePath}`)
        }
        files.push(relativePath)
      }
    }
    files.sort()
    for (const relativePath of files) {
      hash.update(relativePath)
      hash.update('\0')
      hash.update(await this.files.readFile(join(root, relativePath)))
      hash.update('\0')
    }
    return { bundleHash: hash.digest('hex'), files }
  }

  private async copyBundle(files: readonly string[], stage: string): Promise<void> {
    for (const relativePath of files) {
      const destination = join(stage, relativePath)
      await this.files.mkdir(dirname(destination), { recursive: true })
      await this.files.copyFile(join(this.sourceDir, relativePath), destination)
    }
  }

  private async writeReceipt(stage: string, bundle: BundleMetadata): Promise<void> {
    const receipt: InstallReceipt = {
      schemaVersion: RECEIPT_SCHEMA,
      packageName: PACKAGE_NAME,
      bundleHash: bundle.bundleHash,
      extensionVersion: bundle.extensionVersion,
      installedAt: this.now().toISOString(),
    }
    await this.files.writeFile(join(stage, RECEIPT_FILE), `${JSON.stringify(receipt, null, 2)}\n`)
  }

  private async swapStage(stage: string, state: ExtensionInspectionState): Promise<string | undefined> {
    if (state === 'missing') {
      await this.files.rename(stage, this.installDir)
      return undefined
    }
    const backup = `${this.installDir}.backup-${this.uniqueId()}`
    await this.files.rename(this.installDir, backup)
    try {
      await this.files.rename(stage, this.installDir)
    } catch (error) {
      try {
        await this.files.rename(backup, this.installDir)
      } catch {
        throw new ExtensionInstallError(
          'INSTALL_ROLLBACK_FAILED',
          `Extension update failed and rollback also failed; backup remains at ${backup}`,
        )
      }
      throw error
    }
    try {
      await this.files.rm(backup, { recursive: true, force: true })
      return undefined
    } catch {
      return backup
    }
  }

  private asInspection(state: ExtensionInspectionState, bundle: BundleMetadata): ExtensionInspection {
    return {
      state,
      bundleHash: bundle.bundleHash,
      extensionVersion: bundle.extensionVersion,
      installPath: this.installDir,
    }
  }
}

async function optionalLstat(files: ExtensionFileOps, path: string): Promise<Stats | undefined> {
  try {
    return await files.lstat(path)
  } catch (error) {
    if (isNotFound(error)) return undefined
    throw error
  }
}

function isNotFound(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertSafeTarget(sourceDir: string, installDir: string): void {
  if (sourceDir === installDir || parse(installDir).root === installDir) {
    throw new ExtensionInstallError('INSTALL_DIR_UNSAFE', 'Extension install directory is unsafe.')
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Chrome extension setup was cancelled.', 'AbortError')
}
