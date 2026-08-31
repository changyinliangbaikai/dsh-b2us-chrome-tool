import { Context, Service } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as BrowserPlugin from '../../src/index.js'
import type { Config as PluginConfig } from '../../src/config/schema.js'

export interface CordisHarness {
  ctx: Context
  pluginFiber: ReturnType<Context['plugin']>
  routes: readonly WebRoute[]
  dispose(): Promise<void>
}

class TestWebServer extends Service {
  readonly routes: WebRoute[] = []

  constructor(ctx: Context) {
    super(ctx, 'webServer')
  }

  register(route: WebRoute): () => void {
    this.routes.push(route)
    return () => { this.routes.splice(this.routes.indexOf(route), 1) }
  }
}

export async function createCordisHarness(config: PluginConfig): Promise<CordisHarness> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(TokenMeter)
  const webServer = new TestWebServer(ctx)
  const pluginFiber = ctx.plugin({
    name: BrowserPlugin.name,
    inject: BrowserPlugin.inject,
    Config: BrowserPlugin.Config,
    apply: BrowserPlugin.apply,
  }, config)
  await pluginFiber

  return {
    ctx,
    pluginFiber,
    routes: webServer.routes,
    async dispose() {
      await ctx.fiber.dispose()
    },
  }
}
