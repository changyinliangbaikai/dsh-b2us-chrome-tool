import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import type { ChromeSetupService } from '../services/chrome-setup-service.js'
import type { ChromeSetupStatus } from './types.js'
import { EXTENSION_INSTALL_TOOL } from '../tools/setup.js'

const PLUGIN_NAME = 'dsh-auto-chrome-tool'

export function registerSetupApprovalGate(
  ctx: Context,
  setup: ChromeSetupService,
  isConnected: () => boolean,
): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === EXTENSION_INSTALL_TOOL) {
      const status = await setup.currentStatus(isConnected(), exec.signal)
      if (!status.canPrepare) return { kind: 'deny', reason: status.message }
      return {
        kind: 'ask',
        reason: [
          'Allow dsh-auto-chrome-tool to copy its packaged MV3 extension to',
          `${status.installPath} and open chrome://extensions?`,
          'Chrome will still require Developer mode and Load unpacked confirmation.',
        ].join(' '),
      }
    }
    if (!isBrowserOperation(exec.name) || isConnected()) return next()
    const status = await setup.currentStatus(false, exec.signal)
    return {
      kind: 'deny',
      reason: status.state === 'install-required' || status.state === 'update-required'
        ? `${status.message} Call ${EXTENSION_INSTALL_TOOL} first.`
        : status.message,
    }
  })
}

export function registerStartupNotice(
  ctx: Context,
  setup: ChromeSetupService,
  isConnected: () => boolean,
): void {
  ctx.on('agent/session-start', ({ agent }) => {
    const notice = startupNotice(setup.status(isConnected()))
    if (!notice) return
    agent.inject(createUserMessage({
      content: [{ type: 'text', text: notice }],
      source: { kind: 'plugin', plugin: PLUGIN_NAME },
    }))
  })
}

export function startupNotice(status: ChromeSetupStatus): string | undefined {
  if (status.state === 'connected') return undefined
  if (status.state === 'chrome-missing' || status.state === 'platform-unsupported') {
    return [
      `${PLUGIN_NAME} startup check: ${status.message}`,
      'If the user requests browser control, explain this prerequisite and do not attempt browser actions.',
    ].join(' ')
  }
  if (status.state === 'install-required' || status.state === 'update-required') {
    return [
      `${PLUGIN_NAME} startup check: ${status.message}`,
      `Before the first requested browser action, call ${EXTENSION_INSTALL_TOOL}.`,
      'That call uses DSH one-shot approval; Chrome then requires its own Load unpacked confirmation.',
    ].join(' ')
  }
  if (status.state === 'prepared-not-connected') {
    return [
      `${PLUGIN_NAME} startup check: ${status.message}`,
      'Ask the user to enable and connect the extension before browser actions; reopen setup only if requested.',
    ].join(' ')
  }
  return [
    `${PLUGIN_NAME} startup check: ${status.message}`,
    'Automatic setup is blocked; report the exact status before attempting browser actions.',
  ].join(' ')
}

export function logStartupStatus(
  logger: { info(message: string): void; warn(message: string): void },
  status: ChromeSetupStatus,
): void {
  if (status.state === 'chrome-missing' || status.state === 'platform-unsupported') {
    logger.warn(status.message)
    return
  }
  logger.info(status.message)
}

function isBrowserOperation(name: string): boolean {
  return name.startsWith('browser_')
    && name !== 'browser_status'
    && name !== 'browser_extension_status'
}
