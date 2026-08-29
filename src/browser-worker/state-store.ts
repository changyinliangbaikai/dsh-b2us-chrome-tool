import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { ArtifactDeliverableRequest, ArtifactKind } from '../domain/artifacts.js'
import { BROWSER_WORKER_TOOL_NAMES } from './tool-catalog.js'
import {
  failureAction,
  failureCode,
  failureSignature,
  isProgressAction,
  successAction,
  updateCurrentPage,
  type BrowserCurrentPage,
} from './action-ledger.js'

declare const browserTaskIdBrand: unique symbol
export type BrowserTaskId = string & { readonly [browserTaskIdBrand]: true }

declare module '@deepseek-ai/dsh-agent' {
  interface AgentOptions {
    /** Process-local identity of an ephemeral dsh-auto-chrome Browser Worker. */
    browserWorkerTaskId?: BrowserTaskId
  }
}

export type BrowserRolloverReason = 'soft-token-limit' | 'hard-token-limit'
export type BrowserStopReason =
  | 'invalid-tool'
  | 'repeated-failure'
  | 'no-progress'
  | 'max-tool-calls'
  | 'max-steps'
  | 'timeout'

export interface BrowserTaskLimits {
  maxSteps: number
  maxToolCalls: number
  maxNoProgressActions: number
  maxRepeatedFailures: number
  timeoutMs: number
}

export interface BrowserTaskInput {
  goal: string
  constraints: string[]
  deliverables?: ArtifactDeliverableRequest[]
  tabId?: number
  sessionId?: string
}

export interface BrowserTaskCheckpoint {
  goal: string
  constraints: string[]
  deliverables: Array<{ purpose: string; kind: ArtifactKind; required: boolean }>
  generation: number
  target: { tabId?: number; sessionId?: string }
  currentPage?: BrowserCurrentPage
  recentActions: string[]
  budget: {
    steps: number
    toolCalls: number
    noProgressActions: number
    repeatedFailures: number
    lastErrorCode?: string
  }
  previousRollover?: BrowserRolloverReason
}

export interface BrowserRollover {
  reason: BrowserRolloverReason
  measuredTokens: number
}

export interface BrowserTaskStop {
  reason: BrowserStopReason
  steps: number
  toolCalls: number
  noProgressActions: number
  repeatedFailures: number
  elapsedMs: number
  errorCode?: string
}

interface BrowserTaskState extends BrowserTaskCheckpoint {
  createdAt: number
  currentRollover?: BrowserRollover
  currentStop?: BrowserTaskStop
  lastFailureSignature?: string
  invalidTool?: string
  progressRevision: number
  lastScreenshotKey?: string
}

const WORKER_TOOLS: ReadonlySet<string> = new Set([
  ...BROWSER_WORKER_TOOL_NAMES,
  'structured_output',
])

/** Small deterministic task memory; it deliberately has no field for page content or refs. */
export class BrowserTaskStateStore {
  readonly #states = new Map<BrowserTaskId, BrowserTaskState>()

  constructor(private readonly actionHistoryLimit: number) {}

  create(input: BrowserTaskInput): BrowserTaskId {
    const id = `browser-task:${randomUUID()}` as BrowserTaskId
    this.#states.set(id, {
      goal: input.goal,
      constraints: [...input.constraints],
      deliverables: (input.deliverables ?? []).map(({ purpose, kind, required }) => ({
        purpose,
        kind,
        required,
      })),
      generation: 0,
      target: {
        ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      },
      ...(input.tabId === undefined ? {} : { currentPage: { tabId: input.tabId } }),
      recentActions: [],
      budget: {
        steps: 0,
        toolCalls: 0,
        noProgressActions: 0,
        repeatedFailures: 0,
      },
      createdAt: Date.now(),
      progressRevision: 0,
    })
    return id
  }

  beginGeneration(id: BrowserTaskId): number {
    const state = this.#require(id)
    if (state.currentRollover !== undefined) state.previousRollover = state.currentRollover.reason
    delete state.currentRollover
    state.generation += 1
    return state.generation
  }

  checkpoint(id: BrowserTaskId): BrowserTaskCheckpoint {
    const {
      createdAt: _createdAt,
      currentRollover: _rollover,
      currentStop: _stop,
      lastFailureSignature: _signature,
      invalidTool: _invalidTool,
      progressRevision: _progressRevision,
      lastScreenshotKey: _lastScreenshotKey,
      ...checkpoint
    } = this.#require(id)
    return structuredClone(checkpoint)
  }

  rollover(id: BrowserTaskId): BrowserRollover | undefined {
    const value = this.#require(id).currentRollover
    return value === undefined ? undefined : { ...value }
  }

  markRollover(agent: Agent, reason: BrowserRolloverReason, measuredTokens: number): boolean {
    const id = browserWorkerTaskIdOf(agent)
    if (id === undefined) return false
    this.#require(id).currentRollover = { reason, measuredTokens }
    return true
  }

  recordStep(agent: Agent): boolean {
    const id = browserWorkerTaskIdOf(agent)
    if (id === undefined) return false
    this.#require(id).budget.steps += 1
    return true
  }

  enforceLimits(
    agent: Agent,
    limits: BrowserTaskLimits,
    now = Date.now(),
  ): BrowserTaskStop | undefined {
    const id = browserWorkerTaskIdOf(agent)
    if (id === undefined) return undefined
    const state = this.#require(id)
    if (state.currentStop !== undefined) return { ...state.currentStop }
    const elapsedMs = Math.max(0, now - state.createdAt)
    const reason: BrowserStopReason | undefined =
      state.invalidTool !== undefined
        ? 'invalid-tool'
        : state.budget.repeatedFailures >= limits.maxRepeatedFailures
        ? 'repeated-failure'
        : state.budget.noProgressActions >= limits.maxNoProgressActions
          ? 'no-progress'
          : state.budget.toolCalls >= limits.maxToolCalls
            ? 'max-tool-calls'
            : state.budget.steps > limits.maxSteps
              ? 'max-steps'
              : elapsedMs >= limits.timeoutMs
                ? 'timeout'
                : undefined
    if (reason === undefined) return undefined
    state.currentStop = {
      reason,
      steps: state.budget.steps,
      toolCalls: state.budget.toolCalls,
      noProgressActions: state.budget.noProgressActions,
      repeatedFailures: state.budget.repeatedFailures,
      elapsedMs,
      ...(state.budget.lastErrorCode === undefined
        ? {}
        : { errorCode: state.budget.lastErrorCode }),
    }
    return { ...state.currentStop }
  }

  stop(id: BrowserTaskId): BrowserTaskStop | undefined {
    const value = this.#require(id).currentStop
    return value === undefined ? undefined : { ...value }
  }

  recordToolResult(exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): boolean {
    const id = browserWorkerTaskIdOf(exec.agent)
    if (id === undefined) return false
    const state = this.#require(id)
    const pageChanged = !result.isError && updateCurrentPage(state, exec, result.value)
    state.budget.toolCalls += 1
    if (!WORKER_TOOLS.has(exec.name)) {
      state.invalidTool = exec.name.slice(0, 80)
      state.budget.lastErrorCode = 'INVALID_WORKER_TOOL'
      state.budget.noProgressActions += 1
    } else if (result.isError) {
      const code = failureCode(result)
      const signature = failureSignature(exec, code)
      state.budget.repeatedFailures = state.lastFailureSignature === signature
        ? state.budget.repeatedFailures + 1
        : 1
      state.lastFailureSignature = signature
      state.budget.lastErrorCode = code
      state.budget.noProgressActions += 1
    } else if (pageChanged || isProgressAction(exec.name)) {
      state.progressRevision += 1
      state.budget.noProgressActions = 0
      state.budget.repeatedFailures = 0
      delete state.budget.lastErrorCode
      delete state.lastFailureSignature
    } else if (exec.name === 'browser_page_screenshot') {
      const tabId = state.currentPage?.tabId ?? 'unknown'
      const key = `${tabId}:${state.progressRevision}`
      if (state.lastScreenshotKey === key) {
        state.budget.noProgressActions += 1
      } else {
        state.lastScreenshotKey = key
        state.budget.noProgressActions = 0
        state.budget.repeatedFailures = 0
        delete state.budget.lastErrorCode
        delete state.lastFailureSignature
      }
    } else {
      state.budget.noProgressActions += 1
    }
    const action = result.isError
      ? failureAction(exec.name, state.budget.lastErrorCode, state.budget.repeatedFailures)
      : successAction(exec)
    state.recentActions.push(action)
    state.recentActions.splice(0, Math.max(0, state.recentActions.length - this.actionHistoryLimit))
    return true
  }

  remove(id: BrowserTaskId): void {
    this.#states.delete(id)
  }

  #require(id: BrowserTaskId): BrowserTaskState {
    const state = this.#states.get(id)
    if (state === undefined) throw new Error(`Unknown Browser Worker task: ${id}`)
    return state
  }
}

export function browserWorkerTaskIdOf(agent: Agent | undefined): BrowserTaskId | undefined {
  const id = agent?.options.browserWorkerTaskId
  return typeof id === 'string' && id.startsWith('browser-task:') ? id : undefined
}
