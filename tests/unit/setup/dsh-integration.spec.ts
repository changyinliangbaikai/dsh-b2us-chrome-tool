import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import type { ChromeSetupService } from '../../../src/services/chrome-setup-service.js'
import {
  registerSetupApprovalGate,
  registerStartupNotice,
  startupNotice,
  logStartupStatus,
} from '../../../src/setup/dsh-integration.js'
import type { ChromeSetupState, ChromeSetupStatus } from '../../../src/setup/types.js'
import { EXTENSION_INSTALL_TOOL } from '../../../src/tools/setup.js'

type Listener = (...args: any[]) => unknown

function context(): { ctx: Context; listeners: Map<string, Listener> } {
  const listeners = new Map<string, Listener>()
  return {
    ctx: {
      on(name: string, listener: Listener) {
        listeners.set(name, listener)
        return () => undefined
      },
    } as unknown as Context,
    listeners,
  }
}

function status(state: ChromeSetupState, canPrepare = false): ChromeSetupStatus {
  return {
    state,
    message: `message for ${state}`,
    canPrepare,
    chromeConfirmationRequired: canPrepare,
    installPath: '/extension',
    extensionVersion: '1.0.0',
  }
}

function execution(name: string): ToolExecution {
  return {
    name,
    signal: new AbortController().signal,
  } as ToolExecution
}

describe('DSH Chrome setup integration', () => {
  it('delegates unrelated calls, denies unavailable setup, and asks for one-shot approval', async () => {
    const fixture = context()
    const currentStatus = vi.fn(async () => status('install-required', true))
    const setup = { currentStatus } as unknown as ChromeSetupService
    let connected = false
    registerSetupApprovalGate(fixture.ctx, setup, () => connected)
    const listener = fixture.listeners.get('tools/pre-execute') as Listener
    const next = vi.fn(async () => ({ kind: 'allow' }))

    for (const name of ['not_browser', 'browser_status', 'browser_extension_status']) {
      await expect(listener(execution(name), next)).resolves.toEqual({ kind: 'allow' })
    }
    expect(next).toHaveBeenCalledTimes(3)
    expect(currentStatus).not.toHaveBeenCalled()

    await expect(listener(execution('browser_tabs_list'), next)).resolves.toEqual({
      kind: 'deny',
      reason: `message for install-required Call ${EXTENSION_INSTALL_TOOL} first.`,
    })
    currentStatus.mockResolvedValueOnce(status('prepared-not-connected', true))
    await expect(listener(execution('browser_tabs_list'), next)).resolves.toEqual({
      kind: 'deny',
      reason: 'message for prepared-not-connected',
    })

    currentStatus.mockResolvedValueOnce(status('chrome-missing'))
    await expect(listener(execution(EXTENSION_INSTALL_TOOL), next)).resolves.toEqual({
      kind: 'deny',
      reason: 'message for chrome-missing',
    })

    connected = true
    currentStatus.mockResolvedValueOnce(status('prepared-not-connected', true))
    const exec = execution(EXTENSION_INSTALL_TOOL)
    await expect(listener(exec, next)).resolves.toMatchObject({
      kind: 'ask',
      reason: expect.stringContaining('Chrome will still require'),
    })
    expect(currentStatus).toHaveBeenLastCalledWith(true, exec.signal)
    await expect(listener(execution('browser_tabs_list'), next)).resolves.toEqual({ kind: 'allow' })
  })

  it('builds bounded startup guidance for every state family', () => {
    expect(startupNotice(status('connected'))).toBeUndefined()
    for (const state of ['chrome-missing', 'platform-unsupported'] as const) {
      expect(startupNotice(status(state))).toContain('do not attempt browser actions')
    }
    for (const state of ['install-required', 'update-required'] as const) {
      expect(startupNotice(status(state, true))).toContain(EXTENSION_INSTALL_TOOL)
    }
    expect(startupNotice(status('prepared-not-connected', true))).toContain('enable and connect')
    expect(startupNotice(status('blocked'))).toContain('Automatic setup is blocked')
  })

  it('injects a non-waking plugin context at agent session start only when needed', () => {
    const fixture = context()
    let setupStatus = status('install-required', true)
    const setup = { status: () => setupStatus } as unknown as ChromeSetupService
    const inject = vi.fn()
    registerStartupNotice(fixture.ctx, setup, () => false)
    const listener = fixture.listeners.get('agent/session-start') as Listener

    listener({ agent: { inject }, source: 'startup' })
    expect(inject).toHaveBeenCalledWith(expect.objectContaining({
      role: 'user',
      source: { kind: 'plugin', plugin: 'dsh-auto-chrome-tool' },
      content: [expect.objectContaining({ text: expect.stringContaining(EXTENSION_INSTALL_TOOL) })],
    }))

    setupStatus = status('connected')
    listener({ agent: { inject }, source: 'resume' })
    expect(inject).toHaveBeenCalledOnce()
  })

  it('logs unavailable startup states as warnings and usable states as information', () => {
    const logger = { info: vi.fn(), warn: vi.fn() }
    logStartupStatus(logger, status('chrome-missing'))
    logStartupStatus(logger, status('platform-unsupported'))
    logStartupStatus(logger, status('install-required', true))
    expect(logger.warn).toHaveBeenCalledTimes(2)
    expect(logger.info).toHaveBeenCalledOnce()
  })
})
