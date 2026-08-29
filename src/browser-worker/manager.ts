import type { Context } from '@deepseek-ai/cordis'
import { delegationDepthOf, type SubagentResult, type SubagentRun } from '@deepseek-ai/dsh-subagent'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { ArtifactDeliveryCoordinator } from '../services/artifact-delivery.js'
import type { ArtifactStore } from '../services/artifact-store.js'
import { LocatorStore } from '../services/locator-store.js'
import type { ResolvedConfig } from '../config/schema.js'
import type { BrowserTaskRunner } from '../tools/delegate.js'
import {
  BROWSER_WORKER_OUTPUT_SCHEMA,
  validateBrowserWorkerResult,
  type BrowserDelegateResult,
  type BrowserWorkerResult,
} from './output.js'
import { BROWSER_WORKER_PERSONA, browserWorkerPrompt } from './persona.js'
import {
  BrowserTaskStateStore,
  type BrowserTaskId,
  type BrowserTaskInput,
  type BrowserTaskStop,
} from './state-store.js'
import {
  BROWSER_WORKER_PROVIDER,
  BROWSER_WORKER_TOOL_NAMES,
} from './tool-catalog.js'
import {
  ParentBrowserCircuitBreaker,
} from './parent-circuit.js'
import {
  applyParentCircuitDisposition,
  failedDelegateResult,
  parentCircuitOpenResult,
  unavailableDelivery,
} from './delegate-result.js'

/** Owns fresh Browser Worker generations and trusted post-execution artifact delivery. */
export class BrowserWorkerManager implements BrowserTaskRunner {
  readonly #shutdown = new AbortController()
  readonly #active = new Set<Promise<BrowserDelegateResult>>()
  readonly #delivery: ArtifactDeliveryCoordinator | undefined
  readonly #parentCircuit: ParentBrowserCircuitBreaker
  #closing = false

  constructor(
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
    private readonly states: BrowserTaskStateStore,
    private readonly artifacts?: ArtifactStore,
    private readonly locators = new LocatorStore(),
  ) {
    this.#delivery = artifacts === undefined ? undefined : new ArtifactDeliveryCoordinator(artifacts)
    this.#parentCircuit = new ParentBrowserCircuitBreaker(
      config.browserParentMaxDelegationsPerTurn,
      config.browserParentMaxUnsuccessfulDelegationsPerTurn,
    )
  }

  async run(input: BrowserTaskInput, exec: ToolRunContext): Promise<BrowserDelegateResult> {
    if (this.#closing) throw new Error('Browser Worker runtime is shutting down.')
    const parent = exec.agent
    if (parent === undefined || delegationDepthOf(parent) !== 0) {
      throw new Error('browser_delegate_task requires a top-level initiating Agent.')
    }
    const decision = this.#parentCircuit.admit(parent)
    if (!decision.allowed) return parentCircuitOpenResult(decision.snapshot, input)
    const timeout = AbortSignal.timeout(this.config.browserWorkerTaskTimeoutMs)
    const task = this.#runTask(
      input,
      parent,
      AbortSignal.any([exec.signal, this.#shutdown.signal, timeout]),
    ).catch(error => {
      if (exec.signal.aborted || this.#shutdown.signal.aborted || !timeout.aborted) throw error
      return failedDelegateResult(
        `Browser Worker stopped after the ${this.config.browserWorkerTaskTimeoutMs} ms task timeout.`,
        input,
        'Retry after narrowing the browser goal or resolving the page interaction failure.',
      )
    })
    this.#active.add(task)
    let result: BrowserDelegateResult
    try {
      result = await task
    } catch (error) {
      if (!exec.signal.aborted && !this.#shutdown.signal.aborted) {
        this.#parentCircuit.settle(decision.admission, 'failed')
      }
      throw error
    } finally {
      this.#active.delete(task)
    }
    const opened = this.#parentCircuit.settle(decision.admission, result.status)
    return applyParentCircuitDisposition(result, opened)
  }

  async dispose(): Promise<void> {
    if (!this.#closing) {
      this.#closing = true
      this.#shutdown.abort(new Error('Browser Worker runtime was disposed.'))
    }
    await Promise.allSettled([...this.#active])
    this.#parentCircuit.clear()
  }

  async #runTask(
    input: BrowserTaskInput,
    parent: NonNullable<ToolRunContext['agent']>,
    signal: AbortSignal,
  ): Promise<BrowserDelegateResult> {
    const taskId = this.states.create(input)
    this.artifacts?.pinOwner(taskId)
    try {
      for (let rollover = 0; ; rollover += 1) {
        signal.throwIfAborted()
        this.states.beginGeneration(taskId)
        const run = await this.#startGeneration(taskId, parent, signal)
        let result: SubagentResult
        try {
          if (run.localAgent === undefined) {
            return this.#finalize(taskId, input, parent, internalFailure(
              'Browser Worker provider did not publish a local in-process Agent.',
            ))
          }
          result = await run.result
        } finally {
          await run.dispose()
        }
        signal.throwIfAborted()
        const stopped = this.states.stop(taskId)
        if (stopped !== undefined) {
          return this.#finalize(
            taskId,
            input,
            parent,
            stoppedResult(
              stopped,
              this.states.checkpoint(taskId).currentPage?.url,
              this.config.browserWorkerResultMaxBytes,
            ),
          )
        }
        if (result.stopReason === 'completed' && result.structured !== undefined) {
          let structured: BrowserWorkerResult
          try {
            structured = validateBrowserWorkerResult(
              result.structured,
              this.config.browserWorkerResultMaxBytes,
            )
          } catch {
            structured = internalFailure('Browser Worker returned an invalid structured outcome.')
          }
          return this.#finalize(
            taskId,
            input,
            parent,
            structured,
          )
        }
        const pressure = this.states.rollover(taskId)
        if (pressure !== undefined) {
          if (rollover < this.config.browserWorkerMaxRollovers) continue
          return this.#finalize(taskId, input, parent, internalFailure(
            `Browser Worker exhausted ${this.config.browserWorkerMaxRollovers} rollovers at ${pressure.measuredTokens} tokens.`,
          ))
        }
        return this.#finalize(taskId, input, parent, internalFailure(
          `Browser Worker stopped without a valid structured result (${result.stopReason}).`,
        ))
      }
    } finally {
      this.artifacts?.releaseOwner(taskId)
      this.locators.releaseOwner(taskId)
      this.states.remove(taskId)
    }
  }

  async #finalize(
    taskId: BrowserTaskId,
    input: BrowserTaskInput,
    parent: NonNullable<ToolRunContext['agent']>,
    execution: BrowserWorkerResult,
  ): Promise<BrowserDelegateResult> {
    const locators = this.locators.resolveOwnedClaims(taskId, execution.locatorClaims ?? [])
    const requests = input.deliverables ?? []
    const delivery = this.#delivery === undefined
      ? unavailableDelivery(requests)
      : await this.#delivery.deliver(
          taskId,
          parent.session.header.cwd,
          execution.artifacts ?? [],
          requests,
          parent.id,
        )
    const requiredDeliveryFailed = delivery.deliveries.some(
      item => item.required && item.status === 'failed',
    )
    const status = execution.status === 'completed' && requiredDeliveryFailed
      ? 'partial'
      : execution.status
    return {
      status,
      executionStatus: execution.status,
      deliveryStatus: delivery.status,
      summary: requiredDeliveryFailed
        ? `${execution.summary.slice(0, 1000)} Browser execution finished, but at least one required artifact was not delivered.`
        : execution.summary,
      ...(execution.currentUrl === undefined ? {} : { currentUrl: execution.currentUrl }),
      ...(execution.completedActions === undefined
        ? {}
        : { completedActions: execution.completedActions }),
      needsUserDecision: execution.needsUserDecision,
      ...(execution.question === undefined ? {} : { question: execution.question }),
      ...(execution.nextStep === undefined ? {} : { nextStep: execution.nextStep }),
      ...(delivery.artifacts.length === 0 ? {} : { artifacts: delivery.artifacts }),
      ...(locators.length === 0 ? {} : { locators }),
      ...(delivery.deliveries.length === 0 ? {} : { deliveries: delivery.deliveries }),
      sideEffects: execution.sideEffects,
      ...(execution.unmetRequirements === undefined
        ? {}
        : { unmetRequirements: execution.unmetRequirements }),
      retryable: false,
    }
  }

  #startGeneration(
    taskId: BrowserTaskId,
    parent: NonNullable<ToolRunContext['agent']>,
    signal: AbortSignal,
  ): Promise<SubagentRun> {
    const route = this.config.browserWorkerLlmProvider.length === 0
      ? {}
      : {
          provider: this.config.browserWorkerLlmProvider,
          model: this.config.browserWorkerModel,
        }
    return this.ctx.subagents.start(BROWSER_WORKER_PROVIDER, {
      label: 'Browser Worker',
      prompt: browserWorkerPrompt(this.states.checkpoint(taskId)),
      parent,
      signal,
      agentOptions: {
        ...route,
        maxTokens: this.config.browserWorkerMaxOutputTokens,
        browserWorkerTaskId: taskId,
      },
      outputSchema: BROWSER_WORKER_OUTPUT_SCHEMA,
      maxDepth: delegationDepthOf(parent) + 1,
      toolFilter: { allow: BROWSER_WORKER_TOOL_NAMES },
      persona: BROWSER_WORKER_PERSONA,
    })
  }
}

function stoppedResult(
  stop: BrowserTaskStop,
  currentUrl: string | undefined,
  maxBytes: number,
): BrowserWorkerResult {
  const reason = stopReason(stop)
  return validateBrowserWorkerResult({
    status: stop.reason === 'repeated-failure' || stop.reason === 'no-progress'
      ? 'blocked'
      : 'failed',
    summary: `Browser Worker stopped deterministically after ${stop.toolCalls} Worker calls and ${stop.steps} model steps: ${reason}.`,
    ...(currentUrl === undefined ? {} : { currentUrl }),
    needsUserDecision: false,
    nextStep: 'Resolve the reported interaction failure or narrow the browser goal before retrying.',
    sideEffects: 'possible',
  }, maxBytes)
}

function stopReason(stop: BrowserTaskStop): string {
  const error = stop.errorCode === undefined ? '' : ` (${stop.errorCode})`
  const reasons: Record<BrowserTaskStop['reason'], string> = {
    'invalid-tool': `an unavailable tool was called${error}`,
    'repeated-failure': `the same browser failure repeated ${stop.repeatedFailures} times${error}`,
    'no-progress': `${stop.noProgressActions} consecutive actions made no task progress`,
    'max-tool-calls': 'the Worker tool-call budget was exhausted',
    'max-steps': 'the model-step budget was exhausted',
    timeout: `the ${stop.elapsedMs} ms task deadline was reached`,
  }
  return reasons[stop.reason]
}

function internalFailure(summary: string): BrowserWorkerResult {
  return {
    status: 'failed',
    summary,
    needsUserDecision: false,
    nextStep: 'Retry only after narrowing the task or resolving the reported runtime condition.',
    sideEffects: 'possible',
  }
}
