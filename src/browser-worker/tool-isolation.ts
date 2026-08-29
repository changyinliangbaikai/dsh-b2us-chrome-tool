import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent'
import {
  BROWSER_ARTIFACT_DELIVER_TOOL,
  BROWSER_DELEGATE_TOOL,
  LOW_LEVEL_BROWSER_TOOL_NAMES,
  isLowLevelBrowserTool,
} from './tool-catalog.js'
import { browserWorkerTaskIdOf } from './state-store.js'

const LOW_LEVEL_DENIAL = 'Low-level browser tools are executable only by the isolated Browser Worker.'
const PARENT_ONLY_DENIAL = 'Only a top-level Agent may delegate browser work or retry artifact delivery.'
const PARENT_ONLY_TOOLS = [BROWSER_DELEGATE_TOOL, BROWSER_ARTIFACT_DELIVER_TOOL] as const

/** Hide tools per Agent and enforce the same boundary again in the executor. */
export function registerBrowserToolIsolation(ctx: Context): void {
  const restrictions = new Map<Agent, () => void>()
  const restrict = (agent: Agent): void => {
    if (restrictions.has(agent) || browserWorkerTaskIdOf(agent) !== undefined) return
    const deny = delegationDepthOf(agent) === 0
      ? LOW_LEVEL_BROWSER_TOOL_NAMES
      : [...LOW_LEVEL_BROWSER_TOOL_NAMES, ...PARENT_ONLY_TOOLS]
    restrictions.set(agent, agent.ctx.tools.restrict({ deny }))
  }
  for (const agent of ctx.agents.list()) restrict(agent)
  ctx.on('agent/session-start', ({ agent }) => { restrict(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    restrictions.get(agent)?.()
    restrictions.delete(agent)
  })
  ctx.tools.guard((exec) => {
    if (isLowLevelBrowserTool(exec.name) && browserWorkerTaskIdOf(exec.agent) === undefined) {
      return LOW_LEVEL_DENIAL
    }
    if (PARENT_ONLY_TOOLS.includes(exec.name as typeof PARENT_ONLY_TOOLS[number])
      && (exec.agent === undefined || delegationDepthOf(exec.agent) !== 0)) {
      return PARENT_ONLY_DENIAL
    }
    return undefined
  })
  ctx.effect(() => () => {
    for (const dispose of restrictions.values()) dispose()
    restrictions.clear()
  }, 'dsh-auto-chrome-tool:agent-tool-isolation')
}
