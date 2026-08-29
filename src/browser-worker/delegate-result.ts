import type { ArtifactDeliveryReport } from '../services/artifact-delivery.js'
import type { BrowserTaskInput } from './state-store.js'
import type { BrowserDelegateResult } from './output.js'
import type { ParentBrowserCircuitSnapshot } from './parent-circuit.js'

export function applyParentCircuitDisposition(
  result: BrowserDelegateResult,
  opened: ParentBrowserCircuitSnapshot | undefined,
): BrowserDelegateResult {
  if (opened !== undefined) {
    const userInput = opened.openReason === 'needs-user-input'
    return {
      ...result,
      summary: userInput
        ? result.summary
        : `${result.summary.slice(0, 1000)} The parent browser circuit is now open after ${opened.unsuccessfulDelegations} unsuccessful delegations in Agent turn ${opened.turn}.`,
      nextStep: parentCircuitNextStep(),
      retryable: false,
      blockerCode: userInput
        ? 'BROWSER_USER_INPUT_REQUIRED'
        : 'PARENT_BROWSER_CIRCUIT_OPEN',
    }
  }
  return {
    ...result,
    retryable: result.status === 'blocked' || result.status === 'failed',
  }
}

export function parentCircuitOpenResult(
  snapshot: ParentBrowserCircuitSnapshot,
  input: BrowserTaskInput,
): BrowserDelegateResult {
  const deliveries = (input.deliverables ?? []).map(request => ({
    purpose: request.purpose,
    required: request.required,
    status: 'failed' as const,
    errorCode: 'PARENT_BROWSER_CIRCUIT_OPEN',
    message: 'No Browser Worker was started because the parent browser circuit is open.',
  }))
  return {
    status: 'blocked',
    executionStatus: 'blocked',
    deliveryStatus: deliveries.length === 0 ? 'not-requested' : 'failed',
    summary: `No Browser Worker was started in Agent turn ${snapshot.turn}: ${parentCircuitReason(snapshot)}. The turn has used ${snapshot.delegations} browser delegations with ${snapshot.unsuccessfulDelegations} unsuccessful outcomes.`,
    needsUserDecision: false,
    nextStep: parentCircuitNextStep(),
    ...(deliveries.length === 0 ? {} : { deliveries }),
    sideEffects: 'none',
    retryable: false,
    blockerCode: 'PARENT_BROWSER_CIRCUIT_OPEN',
  }
}

export function failedDelegateResult(
  summary: string,
  input: BrowserTaskInput,
  nextStep: string,
): BrowserDelegateResult {
  const delivery = unavailableDelivery(input.deliverables ?? [])
  return {
    status: 'failed',
    executionStatus: 'failed',
    deliveryStatus: delivery.status,
    summary,
    needsUserDecision: false,
    nextStep,
    ...(delivery.deliveries.length === 0 ? {} : { deliveries: delivery.deliveries }),
    sideEffects: 'possible',
    retryable: true,
  }
}

function parentCircuitReason(snapshot: ParentBrowserCircuitSnapshot): string {
  const reasons: Record<ParentBrowserCircuitSnapshot['openReason'], string> = {
    'max-delegations': `the per-turn limit of ${snapshot.maxDelegations} browser delegations was reached`,
    'max-unsuccessful': `the per-turn limit of ${snapshot.maxUnsuccessfulDelegations} unsuccessful browser delegations was reached`,
    'needs-user-input': 'a Browser Worker requested user input',
  }
  return reasons[snapshot.openReason]
}

function parentCircuitNextStep(): string {
  return 'Do not call browser_delegate_task again in this parent Agent turn. Report the blocker or ask the user for the required input; a later user turn resets this browser-only circuit.'
}

export function unavailableDelivery(
  requests: NonNullable<BrowserTaskInput['deliverables']>,
): ArtifactDeliveryReport {
  if (requests.length === 0) return { status: 'not-requested', artifacts: [], deliveries: [] }
  return {
    status: 'failed',
    artifacts: [],
    deliveries: requests.map(request => ({
      purpose: request.purpose,
      required: request.required,
      status: 'failed',
      errorCode: 'DELIVERY_UNAVAILABLE',
      message: 'Trusted artifact delivery is unavailable in this runtime.',
    })),
  }
}
