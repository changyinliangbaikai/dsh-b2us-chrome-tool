import { afterEach, describe, expect, it, vi } from 'vitest'
import { FrameBroker } from '../../../src/extension/background/frame-broker.js'
import { RefDirectory } from '../../../src/extension/background/ref-directory.js'

const originalChrome = globalThis.chrome

afterEach(() => {
  globalThis.chrome = originalChrome
})

describe('extension frame broker', () => {
  it('discovers content-script documents through webNavigation and targets document ids', async () => {
    const getContexts = vi.fn().mockResolvedValue([])
    const getAllFrames = vi.fn().mockResolvedValue([
      { frameId: 3, parentFrameId: 0, documentId: 'child-document', url: 'https://child.example/' },
      { frameId: 0, parentFrameId: -1, documentId: 'main-document', url: 'https://main.example/' },
    ])
    const sendMessage = vi.fn(async (
      _tabId: number,
      _message: unknown,
      options: { documentId?: string },
    ) => ({
      ok: true,
      result: {
        snapshotId: `snapshot-${options.documentId}`,
        text: `text-${options.documentId}`,
        elements: [],
      },
    }))
    globalThis.chrome = {
      runtime: {
        ContextType: { TAB: 'TAB' },
        getContexts,
      },
      webNavigation: { getAllFrames },
      tabs: { sendMessage },
    } as unknown as typeof chrome

    const broker = new FrameBroker(new RefDirectory())
    await expect(broker.observe(41, { maxElements: 10, maxTextChars: 100 }))
      .resolves.toMatchObject([
        { frameId: 0, parentFrameId: -1, documentId: 'main-document', url: 'https://main.example/' },
        { frameId: 3, parentFrameId: 0, documentId: 'child-document', url: 'https://child.example/' },
      ])

    expect(getAllFrames).toHaveBeenCalledWith({ tabId: 41 })
    expect(getContexts).not.toHaveBeenCalled()
    expect(sendMessage).toHaveBeenCalledTimes(2)
    expect(sendMessage).toHaveBeenCalledWith(
      41,
      expect.objectContaining({ kind: 'content.command', action: 'page.observe' }),
      { documentId: 'main-document' },
    )
    expect(sendMessage).toHaveBeenCalledWith(
      41,
      expect.objectContaining({ kind: 'content.command', action: 'page.observe' }),
      { documentId: 'child-document' },
    )
  })

  it('reports an uncontrollable document when Chrome returns no navigable frames', async () => {
    globalThis.chrome = {
      runtime: {
        ContextType: { TAB: 'TAB' },
        getContexts: vi.fn().mockResolvedValue([]),
      },
      webNavigation: { getAllFrames: vi.fn().mockResolvedValue(undefined) },
      tabs: { sendMessage: vi.fn() },
    } as unknown as typeof chrome

    const broker = new FrameBroker(new RefDirectory())
    await expect(broker.observe(9, {})).rejects.toMatchObject({
      code: 'CONTENT_SCRIPT_UNAVAILABLE',
      message: 'No controllable document exists in this tab.',
    })
  })

  it('routes a verified locator to the observed document and decorates child-frame scope', async () => {
    const getAllFrames = vi.fn().mockResolvedValue([
      { frameId: 0, parentFrameId: -1, documentId: 'main-doc', url: 'https://main.example/' },
      { frameId: 4, parentFrameId: 0, documentId: 'child-doc', url: 'https://child.example/form' },
    ])
    const sendMessage = vi.fn(async (
      _tabId: number,
      message: { action: string },
      options: { documentId?: string },
    ) => {
      if (message.action === 'page.observe') {
        return {
          ok: true,
          result: {
            snapshotId: `snapshot-${options.documentId}`,
            text: '',
            elements: [{ ref: `ref-${options.documentId}` }],
          },
        }
      }
      return {
        ok: true,
        result: {
          scope: 'document',
          recommended: {
            type: 'css', value: 'button[data-testid="save"]', matchCount: 1,
            verified: true, stability: 'high', strategy: 'test-attribute',
          },
          candidates: [{
            type: 'css', value: 'button[data-testid="save"]', matchCount: 1,
            verified: true, stability: 'high', strategy: 'test-attribute',
          }],
          limitations: [],
        },
      }
    })
    globalThis.chrome = {
      webNavigation: { getAllFrames },
      tabs: { sendMessage },
    } as unknown as typeof chrome
    const broker = new FrameBroker(new RefDirectory())
    await broker.observe(51, {})
    await expect(broker.locate(51, 'ref-child-doc', { formats: ['css'] }))
      .resolves.toMatchObject({
        frame: {
          frameId: 4, parentFrameId: 0, url: 'https://child.example/form',
          origin: 'https://child.example', isMainFrame: false,
        },
        limitations: ['FRAME_LOCAL_SELECTOR'],
        recommended: { verified: true, matchCount: 1 },
      })
    expect(sendMessage).toHaveBeenLastCalledWith(
      51,
      expect.objectContaining({ action: 'page.locator' }),
      { documentId: 'child-doc' },
    )
  })
})
