import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureScreenshot } from '../../../src/extension/background/tab-commands.js'

const originalChrome = globalThis.chrome

afterEach(() => {
  globalThis.chrome = originalChrome
})

function installChrome(options: {
  attach?: () => Promise<void>
  sendCommand?: () => Promise<unknown>
}) {
  const attach = vi.fn(options.attach ?? (async () => undefined))
  const sendCommand = vi.fn(options.sendCommand ?? (async () => ({ data: 'c2NyZWVuc2hvdA==' })))
  const detach = vi.fn(async () => undefined)
  globalThis.chrome = {
    tabs: {
      get: vi.fn(async () => ({ id: 17, windowId: 4, active: false })),
    },
    debugger: { attach, sendCommand, detach },
  } as unknown as typeof chrome
  return { attach, sendCommand, detach }
}

describe('extension screenshot capture', () => {
  it('captures a background tab through CDP and detaches its temporary debugger', async () => {
    const api = installChrome({})

    await expect(captureScreenshot({ tabId: 17, format: 'jpeg', quality: 82 }))
      .resolves.toEqual({
        dataUrl: 'data:image/jpeg;base64,c2NyZWVuc2hvdA==',
        format: 'jpeg',
      })

    expect(api.attach).toHaveBeenCalledWith({ tabId: 17 }, '1.3')
    expect(api.sendCommand).toHaveBeenCalledWith(
      { tabId: 17 },
      'Page.captureScreenshot',
      {
        format: 'jpeg',
        quality: 82,
        fromSurface: true,
        captureBeyondViewport: false,
      },
    )
    expect(api.detach).toHaveBeenCalledWith({ tabId: 17 })
  })

  it('reuses an existing debugger attachment without detaching it', async () => {
    const api = installChrome({
      attach: async () => { throw new Error('Already attached') },
    })

    await expect(captureScreenshot({ tabId: 17, format: 'png' }))
      .resolves.toMatchObject({ format: 'png' })

    expect(api.sendCommand).toHaveBeenCalledWith(
      { tabId: 17 },
      'Page.captureScreenshot',
      {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      },
    )
    expect(api.detach).not.toHaveBeenCalled()
  })

  it('returns a stable extension error when debugger capture is unavailable', async () => {
    installChrome({
      attach: async () => { throw new Error('Another debugger owns the tab') },
      sendCommand: async () => { throw new Error('Not attached') },
    })

    await expect(captureScreenshot({ tabId: 17, format: 'png' })).rejects.toMatchObject({
      code: 'SCREENSHOT_FAILED',
      message: 'Could not capture the Chrome tab.',
    })
  })
})
