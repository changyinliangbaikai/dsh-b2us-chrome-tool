// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { ChromeSettingsSnapshot } from '../../src/settings/types.js'
import {
  ChromeSettingsPage,
  type ChromeSettingsPageProps,
} from '../../src/client/ChromeSettingsPage.js'
import { zh, type ChromeSettingsLocaleKey } from '../../src/client/locales.js'

afterEach(cleanup)

function translate(key: ChromeSettingsLocaleKey): string {
  return zh[key]
}

function snapshot(overrides: Partial<ChromeSettingsSnapshot> = {}): ChromeSettingsSnapshot {
  return {
    setup: {
      state: 'prepared-not-connected',
      message: 'prepared',
      canPrepare: true,
      chromeConfirmationRequired: true,
      installPath: '/Users/example/.dsh-auto-chrome-tool/extension',
      extensionVersion: '0.3.1',
      chrome: {
        platform: 'darwin', channel: 'stable', executablePath: '/Applications/Google Chrome.app/Chrome', source: 'known-path',
      },
    },
    bridge: {
      state: 'listening',
      address: 'ws://127.0.0.1:17321',
      pendingRequests: 0,
      sessions: [],
    },
    pairing: {
      enabled: true,
      host: '127.0.0.1',
      port: 17321,
      token: '0123456789abcdef0123456789abcdef',
    },
    ...overrides,
  }
}

function page(props: {
  readonly loadStatus?: (signal: AbortSignal) => Promise<ChromeSettingsSnapshot>
  readonly copyText?: (value: string) => Promise<void>
} = {}): ReactNode {
  const pageProps = {
    t: translate,
    downloadUrl: '/dsh-auto-chrome-tool/extension.zip',
    loadStatus: props.loadStatus ?? (() => Promise.resolve(snapshot())),
    copyText: props.copyText ?? (() => Promise.resolve()),
  } as ChromeSettingsPageProps
  return <ChromeSettingsPage {...pageProps} />
}

describe('Chrome settings page', () => {
  it('renders detection, download, pairing values, and the four installation steps', async () => {
    const copyText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue()
    render(page({ copyText }))
    expect(await screen.findByText('已检测到')).toBeTruthy()
    expect(screen.getByText('已准备，等待连接')).toBeTruthy()
    const download = screen.getByRole('link', { name: /下载扩展 ZIP/ })
    expect(download.getAttribute('href')).toBe('/dsh-auto-chrome-tool/extension.zip')
    expect(screen.getByDisplayValue('127.0.0.1')).toBeTruthy()
    expect(screen.getByDisplayValue('17321')).toBeTruthy()
    expect(screen.getByText('/Users/example/.dsh-auto-chrome-tool/extension')).toBeTruthy()
    expect(screen.getByText('下载并解压')).toBeTruthy()
    expect(screen.getByText('连接并验证')).toBeTruthy()

    const token = screen.getByLabelText('配对令牌') as HTMLInputElement
    expect(token.type).toBe('password')
    fireEvent.click(screen.getByRole('button', { name: '显示' }))
    expect(token.type).toBe('text')
    fireEvent.click(screen.getAllByRole('button', { name: '复制' })[0]!)
    await waitFor(() => { expect(copyText).toHaveBeenCalledWith('127.0.0.1') })
    expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy()
  })

  it('shows missing Chrome, disabled-pairing guidance, and copy failures', async () => {
    const missing = snapshot({
      setup: {
        state: 'chrome-missing', message: 'missing', canPrepare: false,
        chromeConfirmationRequired: false, installPath: '/extension', extensionVersion: '0.3.1',
      },
      bridge: {
        state: 'disabled', address: 'ws://127.0.0.1:17321', pendingRequests: 0, sessions: [],
      },
      pairing: { enabled: false, host: '127.0.0.1', port: 17321 },
    })
    render(page({
      loadStatus: () => Promise.resolve(missing),
      copyText: () => Promise.reject(new Error('denied')),
    }))
    expect(await screen.findByText('未检测到')).toBeTruthy()
    expect(screen.getByRole('link', { name: /下载 Google Chrome/ })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('当前未配置令牌')
    fireEvent.click(screen.getAllByRole('button', { name: '复制' })[0]!)
    expect(await screen.findByText('复制失败，请选中内容后手动复制。')).toBeTruthy()
  })

  it('refreshes the snapshot and contains load failures', async () => {
    const connected = snapshot({
      setup: { ...snapshot().setup, state: 'connected' },
      bridge: {
        ...snapshot().bridge,
        sessions: [{
          id: 'session-1', extensionId: 'abcdefghijklmnopabcdefghijklmnop',
          extensionVersion: '0.3.1', capabilities: ['tabs.list'],
          connectedAt: '2026-08-24T00:00:00.000Z', lastSeenAt: '2026-08-24T00:00:01.000Z',
        }],
      },
    })
    const loadStatus = vi.fn()
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(connected)
    const { rerender } = render(page({ loadStatus }))
    await screen.findByText('等待扩展连接')
    fireEvent.click(screen.getByRole('button', { name: /重新检测/ }))
    expect(await screen.findByText('配套扩展已通过身份验证，可以执行浏览器任务。')).toBeTruthy()
    expect(loadStatus).toHaveBeenCalledTimes(2)

    rerender(page({ loadStatus: () => Promise.reject(new Error('host offline')) }))
    expect(await screen.findByText('无法读取 Chrome 状态。')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('host offline')
  })
})
