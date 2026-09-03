import { describe, expect, it, vi } from 'vitest'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import {
  BROWSER_RESULT_EXPIRED_TEXT,
  expireBrowserToolResults,
} from '../../../src/browser-worker/result-expiry.js'

function appendResult(session: Session, turn: number, step: number, name: string, text: string): void {
  const callId = ToolCallId(`${name}-${turn}-${step}`)
  const call = session.append('tool/call', { turn, step, callId, name, arguments: '{}' })
  session.append('tool/result', {
    turn,
    step,
    message: createToolResultMessage({
      callId,
      content: [{ type: 'text', text }],
      isError: false,
    }),
  }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
}

describe('Browser Worker one-step tool-result retention', () => {
  it('expires browser results older than the immediately preceding step', () => {
    const session = Session.create(SessionId('worker-expiry'))
    appendResult(session, 1, 1, 'browser_page_observe', 'RAW PAGE A')
    appendResult(session, 1, 2, 'browser_page_click', 'CLICKED')
    appendResult(session, 1, 2, 'unrelated_tool', 'KEEP ME')
    expect(expireBrowserToolResults(session, { turn: 1, step: 3 })).toBe(1)
    const derived = JSON.stringify(session.deriveMessages())
    expect(derived).toContain(BROWSER_RESULT_EXPIRED_TEXT)
    expect(derived).not.toContain('RAW PAGE A')
    expect(derived).toContain('CLICKED')
    expect(derived).toContain('KEEP ME')
    expect(expireBrowserToolResults(session, { turn: 1, step: 3 })).toBe(0)
  })

  it('expires browser results from an earlier turn', () => {
    const session = Session.create(SessionId('worker-cross-turn'))
    appendResult(session, 1, 4, 'browser_tabs_list', 'MANY TABS')
    expect(expireBrowserToolResults(session, { turn: 2, step: 1 })).toBe(1)
    expect(JSON.stringify(session.deriveMessages())).not.toContain('MANY TABS')
  })

  it('ignores an orphan result whose originating tool name is unavailable', () => {
    const source = Session.create(SessionId('worker-orphan-result-source'))
    appendResult(source, 1, 1, 'browser_page_observe', 'UNCLASSIFIED RESULT')
    const result = source.snapshotEvents()[1]
    if (result?.type !== 'tool/result') throw new Error('Missing result fixture.')
    const append = vi.fn()
    const events = [{ ...result, seq: 0 }]
    const orphanOnly = {
      snapshotEvents: () => events,
      eventAt: (seq: number) => events[seq],
      surface: { nodes: new Set([0]) },
      append,
    } as unknown as Session
    expect(expireBrowserToolResults(orphanOnly, { turn: 2, step: 1 })).toBe(0)
    expect(append).not.toHaveBeenCalled()
  })
})
