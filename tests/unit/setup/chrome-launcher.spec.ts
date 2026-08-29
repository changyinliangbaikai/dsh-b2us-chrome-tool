import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  CHROME_EXTENSIONS_URL,
  openChromeExtensions,
  type ChromeProcessFactory,
} from '../../../src/setup/chrome-launcher.js'

function child(): { process: ChildProcess; unref: ReturnType<typeof vi.fn> } {
  const unref = vi.fn()
  const process = Object.assign(new EventEmitter(), { unref }) as unknown as ChildProcess
  return { process, unref }
}

describe('Chrome extensions-page launcher', () => {
  it('passes only the extensions URL, detaches after spawn, and removes the error listener', async () => {
    const fake = child()
    const factory: ChromeProcessFactory = vi.fn((_path, _args) => {
      queueMicrotask(() => fake.process.emit('spawn'))
      return fake.process
    })

    await expect(openChromeExtensions('/opt/google/chrome', factory)).resolves.toBeUndefined()
    expect(factory).toHaveBeenCalledWith('/opt/google/chrome', [CHROME_EXTENSIONS_URL])
    expect(fake.unref).toHaveBeenCalledOnce()
    expect(fake.process.listenerCount('error')).toBe(0)
  })

  it('rejects synchronous factory failures and asynchronous spawn failures', async () => {
    await expect(openChromeExtensions('/missing', () => { throw new Error('sync failure') }))
      .rejects.toThrow('sync failure')

    const fake = child()
    const pending = openChromeExtensions('/missing', () => fake.process)
    queueMicrotask(() => fake.process.emit('error', new Error('async failure')))
    await expect(pending).rejects.toThrow('async failure')
    expect(fake.unref).not.toHaveBeenCalled()
  })

  it('uses the real detached Node spawn implementation', async () => {
    await expect(openChromeExtensions(process.execPath)).resolves.toBeUndefined()
  })
})
