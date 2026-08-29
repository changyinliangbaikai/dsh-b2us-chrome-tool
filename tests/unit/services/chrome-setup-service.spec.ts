import { describe, expect, it, vi } from 'vitest'
import { ChromeSetupService } from '../../../src/services/chrome-setup-service.js'
import type {
  ExtensionBundleInstaller,
  ExtensionInstallResult,
} from '../../../src/setup/extension-installer.js'
import type {
  ChromeInstallation,
  ExtensionInspection,
  ExtensionInspectionState,
} from '../../../src/setup/types.js'

const chrome: ChromeInstallation = {
  platform: 'linux',
  channel: 'stable',
  executablePath: '/opt/google/chrome/google-chrome',
  source: 'known-path',
}

function inspection(state: ExtensionInspectionState): ExtensionInspection {
  return {
    state,
    bundleHash: 'a'.repeat(64),
    extensionVersion: '1.0.0',
    installPath: '/extension',
  }
}

function installResult(changed = true): ExtensionInstallResult {
  return { ...inspection('prepared'), changed }
}

function fakeInstaller(
  state: ExtensionInspectionState = 'missing',
  result: ExtensionInstallResult = installResult(),
): ExtensionBundleInstaller & {
  inspect: ReturnType<typeof vi.fn>
  install: ReturnType<typeof vi.fn>
} {
  return {
    installDir: '/extension',
    inspect: vi.fn(async () => inspection(state)),
    install: vi.fn(async () => result),
  } as unknown as ExtensionBundleInstaller & {
    inspect: ReturnType<typeof vi.fn>
    install: ReturnType<typeof vi.fn>
  }
}

function service(
  state: ExtensionInspectionState = 'missing',
  options: { platform?: NodeJS.Platform; openChromeOnInstall?: boolean } = {},
  located: ChromeInstallation | null = chrome,
  open: (path: string) => Promise<void> = async () => undefined,
): { subject: ChromeSetupService; installer: ReturnType<typeof fakeInstaller>; locate: ReturnType<typeof vi.fn> } {
  const installer = fakeInstaller(state)
  const locate = vi.fn(async () => located ?? undefined)
  const subject = new ChromeSetupService(installer, {
    preferredChromePath: '',
    openChromeOnInstall: options.openChromeOnInstall ?? true,
    platform: options.platform ?? 'linux',
  }, { locate, open })
  return { subject, installer, locate }
}

describe('Chrome setup service', () => {
  it('requires initialization and a completed inspection for synchronous status', async () => {
    const { subject, installer } = service()
    expect(() => subject.status(false)).toThrow('not initialized')
    installer.inspect.mockRejectedValueOnce(new Error('inspection failed'))
    await expect(subject.initialize()).rejects.toThrow('inspection failed')
    expect(() => subject.status(false)).toThrow('Use statusAsync')
  })

  it('reports unsupported platforms and missing Chrome without inspecting the bundle', async () => {
    const unsupported = service('missing', { platform: 'freebsd' })
    await expect(unsupported.subject.initialize()).resolves.toMatchObject({
      state: 'platform-unsupported',
      canPrepare: false,
      chromeConfirmationRequired: false,
      extensionVersion: 'unknown',
    })
    expect(unsupported.locate).not.toHaveBeenCalled()
    expect(unsupported.installer.inspect).not.toHaveBeenCalled()
    expect(unsupported.subject.status(false).state).toBe('platform-unsupported')
    await expect(unsupported.subject.currentStatus(true, new AbortController().signal))
      .resolves.toMatchObject({ state: 'connected' })

    const missing = service('missing', {}, null)
    await expect(missing.subject.statusAsync(false, new AbortController().signal))
      .resolves.toMatchObject({ state: 'chrome-missing', canPrepare: false })
    expect(missing.locate).toHaveBeenCalledOnce()
    expect(missing.installer.inspect).not.toHaveBeenCalled()
    expect(missing.subject.status(false).state).toBe('chrome-missing')
    await expect(missing.subject.currentStatus(true, new AbortController().signal))
      .resolves.toMatchObject({ state: 'connected' })
  })

  it.each([
    ['missing', 'install-required', true],
    ['update-required', 'update-required', true],
    ['prepared', 'prepared-not-connected', true],
    ['unowned', 'blocked', false],
    ['tampered', 'blocked', false],
  ] as const)('maps inspection %s to setup state %s', async (inspectionState, setupState, canPrepare) => {
    const { subject } = service(inspectionState)
    const status = await subject.currentStatus(false, new AbortController().signal)
    expect(status).toMatchObject({
      state: setupState,
      canPrepare,
      chromeConfirmationRequired: true,
      chrome,
      extensionVersion: '1.0.0',
    })
    expect(subject.status(false)).toEqual(status)
  })

  it('reports a live authenticated extension without inspecting its prepared directory', async () => {
    const { subject, installer } = service()
    await expect(subject.currentStatus(true, new AbortController().signal)).resolves.toMatchObject({
      state: 'connected',
      canPrepare: true,
      chromeConfirmationRequired: false,
      chrome,
    })
    expect(installer.inspect).not.toHaveBeenCalled()
    expect(subject.status(true).state).toBe('connected')
  })

  it('prepares the extension, opens Chrome, and returns bounded manual confirmation steps', async () => {
    const open = vi.fn(async () => undefined)
    const { subject, installer } = service('missing', {}, chrome, open)
    const result = await subject.install(false, new AbortController().signal)

    expect(installer.install).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledWith(chrome.executablePath)
    expect(result).toMatchObject({
      state: 'prepared-not-connected',
      changed: true,
      openedChrome: true,
      chromeConfirmationRequired: true,
    })
    expect(result.instructions).toHaveLength(3)
    expect(result.instructions.join(' ')).toContain('/extension')
  })

  it('can prepare without launching Chrome and preserves connected status', async () => {
    const open = vi.fn(async () => undefined)
    const disabled = service('prepared', { openChromeOnInstall: false }, chrome, open)
    disabled.installer.install.mockResolvedValueOnce(installResult(false))
    await expect(disabled.subject.install(true, new AbortController().signal)).resolves.toMatchObject({
      state: 'connected',
      changed: false,
      openedChrome: false,
    })
    expect(open).not.toHaveBeenCalled()
  })

  it('returns both Error and non-Error Chrome launch failures as setup diagnostics', async () => {
    const errorFailure = service('missing', {}, chrome, async () => { throw new Error('launch denied') })
    await expect(errorFailure.subject.install(false, new AbortController().signal))
      .resolves.toMatchObject({ openedChrome: false, launchError: 'launch denied' })

    const stringFailure = service('missing', {}, chrome, async () => { throw 'offline' })
    await expect(stringFailure.subject.install(false, new AbortController().signal))
      .resolves.toMatchObject({ openedChrome: false, launchError: 'offline' })
  })

  it('fails before preparation when Chrome or the platform is unavailable', async () => {
    const missing = service('missing', {}, null)
    await expect(missing.subject.install(false, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CHROME_NOT_FOUND' })
    expect(missing.installer.install).not.toHaveBeenCalled()

    const unsupported = service('missing', { platform: 'aix' })
    await expect(unsupported.subject.install(false, new AbortController().signal))
      .rejects.toMatchObject({ code: 'CHROME_NOT_FOUND' })
  })

  it('honors cancellation before and immediately after Chrome detection', async () => {
    const before = service()
    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    await expect(before.subject.currentStatus(false, alreadyAborted.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(before.locate).not.toHaveBeenCalled()

    const afterController = new AbortController()
    const afterInstaller = fakeInstaller()
    const after = new ChromeSetupService(afterInstaller, {
      preferredChromePath: '/configured',
      openChromeOnInstall: true,
      platform: 'linux',
    }, {
      async locate(preferredPath) {
        expect(preferredPath).toBe('/configured')
        afterController.abort()
        return chrome
      },
      open: async () => undefined,
    })
    await expect(after.initialize(afterController.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(afterInstaller.inspect).not.toHaveBeenCalled()
  })

  it('uses the real default detector and launcher adapters', async () => {
    const installer = fakeInstaller('missing')
    const subject = new ChromeSetupService(installer, {
      preferredChromePath: process.execPath,
      openChromeOnInstall: true,
      platform: process.platform,
    })
    await expect(subject.initialize()).resolves.toMatchObject({ state: 'install-required' })
    await expect(subject.install(false, new AbortController().signal))
      .resolves.toMatchObject({ openedChrome: true })
  })
})
