import type { Context } from '@deepseek-ai/cordis'
import { browserWorkerTaskIdOf } from './state-store.js'

/**
 * Tool restrictions and tool guidance must describe the same world. Remove
 * inherited per-tool prompt sections that are not present in this Worker's schema.
 */
export function registerBrowserWorkerPromptFilter(ctx: Context): void {
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembled = await next()
    if (browserWorkerTaskIdOf(context.agent) === undefined) return assembled
    const visible = new Set(assembled.tools.map(tool => tool.name))
    return {
      ...assembled,
      sections: assembled.sections.filter((section) => {
        if (!section.name.startsWith('tool:')) return true
        return visible.has(section.name.slice('tool:'.length))
      }),
    }
  })
}

/** Teach parent Agents the trusted hand-off contract without exposing it to Workers. */
export function registerBrowserDelegationGuidance(ctx: Context): void {
  ctx.inject(['systemPrompt'], (promptCtx) => {
    promptCtx.effect(
      () => promptCtx.systemPrompt.section({
        name: 'dsh-auto-chrome:delegation-safety',
        order: 90,
        text: context => browserWorkerTaskIdOf(context.agent) === undefined
          ? `When using browser_delegate_task:
- Declare each requested screenshot, download, export, trace, or captured response as a typed deliverable relative to the initiating session cwd.
- Do not put a host output path in the browser goal; the trusted host delivers declared artifacts after browser execution.
- Never read or place plaintext passwords, tokens, API keys, or other credentials in the delegated goal or constraints. Do not bypass this boundary through shell output, local files, temporary servers, page content, or another tool. Prefer Chrome autofill; otherwise stop for a trusted credential capability.
- Treat status=partial as browser execution already having occurred. Retry only the verified artifact with browser_artifact_deliver; do not replay side-effecting browser work.
- For Selenium or other reusable automation code, ask the Browser Worker to capture every required target with browser_page_locator. Use only the trusted locators returned by browser_delegate_task; never invent or emit placeholder selectors. A child-frame locator is frame-local and requires an independently verified frame-switch path. For open Shadow DOM, traverse the returned shadowPath before applying the recommended selector. Run the generated automation against the live page and refresh failed locators before declaring it complete.
- Honor the structured retryable field. When retryable=false or blockerCode=PARENT_BROWSER_CIRCUIT_OPEN, do not call browser_delegate_task again in the current Agent turn; report the blocker or ask the user. A later user turn resets this browser-only circuit.`
          : '',
      }),
      'dsh-auto-chrome-tool:delegation-guidance',
    )
  })
}
