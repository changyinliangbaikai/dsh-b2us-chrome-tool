import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-token-meter'
import type { ResolvedConfig } from '../config/schema.js'
import { expireBrowserToolResults } from './result-expiry.js'
import {
  BrowserTaskStateStore,
  browserWorkerTaskIdOf,
  type BrowserRolloverReason,
  type BrowserTaskLimits,
} from './state-store.js'

/** Attach one-step browser-result retention and independent Worker pressure limits. */
export function registerBrowserWorkerContext(
  ctx: Context,
  states: BrowserTaskStateStore,
  config: ResolvedConfig,
): void {
  ctx.on('tools/result', (exec, result) => {
    states.recordToolResult(exec, result)
  })
  ctx.on('agent/pre-step', async (
    { agent, turn, step },
    next,
  ): Promise<PreStepDecision> => {
    if (browserWorkerTaskIdOf(agent) === undefined) return next()
    states.recordStep(agent)
    const stopped = states.enforceLimits(agent, limitsFrom(config))
    if (stopped !== undefined) return { kind: 'reject' }
    expireBrowserToolResults(agent.session, { turn, step })
    const tokens = ctx.tokenMeter.measure(agent.session).totalTokens
    if (tokens < config.browserWorkerSoftTokenLimit) return next()
    const reason: BrowserRolloverReason = tokens >= config.browserWorkerHardTokenLimit
      ? 'hard-token-limit'
      : 'soft-token-limit'
    states.markRollover(agent, reason, tokens)
    return { kind: 'reject' }
  }, { prepend: true })
}

function limitsFrom(config: ResolvedConfig): BrowserTaskLimits {
  return {
    maxSteps: config.browserWorkerMaxSteps,
    maxToolCalls: config.browserWorkerMaxToolCalls,
    maxNoProgressActions: config.browserWorkerMaxNoProgressActions,
    maxRepeatedFailures: config.browserWorkerMaxRepeatedFailures,
    timeoutMs: config.browserWorkerTaskTimeoutMs,
  }
}
