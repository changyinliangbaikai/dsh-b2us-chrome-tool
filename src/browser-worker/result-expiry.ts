import { freezeMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, ToolResultMessage } from '@deepseek-ai/dsh-session'
import { isLowLevelBrowserTool } from './tool-catalog.js'

export const BROWSER_RESULT_EXPIRED_TEXT = '[Browser tool result expired after one inference. Re-observe or query the live page before using element refs.]'

interface StepPosition {
  turn: number
  step: number
}

/** Replace old browser result surface nodes while preserving their complete event envelope. */
export function expireBrowserToolResults(session: Session, current: StepPosition): number {
  const namesByCallId = toolNames(session.snapshotEvents())
  const candidates: Array<SessionEvent<'tool/result'>> = []
  for (const seq of [...session.surface.nodes]) {
    const event = session.eventAt(seq)
    if (event?.type !== 'tool/result' || isExpired(event)) continue
    const callId = String(event.data.message.source.callId)
    if (!isLowLevelBrowserTool(namesByCallId.get(callId) ?? '')) continue
    if (isOlderThanPreviousStep(event, current)) candidates.push(event)
  }
  for (const event of candidates) replaceResult(session, event)
  return candidates.length
}

function toolNames(events: readonly SessionEvent[]): Map<string, string> {
  const names = new Map<string, string>()
  for (const event of events) {
    if (event.type === 'tool/call') names.set(String(event.data.callId), event.data.name)
  }
  return names
}

function isOlderThanPreviousStep(
  event: SessionEvent<'tool/result'>,
  current: StepPosition,
): boolean {
  return event.data.turn < current.turn
    || (event.data.turn === current.turn && event.data.step < current.step - 1)
}

function isExpired(event: SessionEvent<'tool/result'>): boolean {
  const block = event.data.message.content[0]
  return block.content.length === 1
    && block.content[0]?.type === 'text'
    && block.content[0].text === BROWSER_RESULT_EXPIRED_TEXT
}

function replaceResult(session: Session, event: SessionEvent<'tool/result'>): void {
  const result = event.data.message.content[0]
  const message = freezeMessage<ToolResultMessage>({
    ...event.data.message,
    content: [{
      ...result,
      content: [{ type: 'text', text: BROWSER_RESULT_EXPIRED_TEXT }],
    }],
  })
  session.append('tool/result', {
    ...event.data,
    message,
  }, {
    surfaceOp: { op: 'replace', start: event.seq, end: event.seq },
    sourceEventSeqs: [event.seq],
  })
}
