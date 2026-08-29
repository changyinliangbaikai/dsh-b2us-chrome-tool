import type { BrowserTaskRunner } from '../../src/tools/delegate.js'
import type { ArtifactDeliveryCoordinator } from '../../src/services/artifact-delivery.js'

export const BROWSER_WORKER_TEST_CONFIG = {
  browserWorkerLlmProvider: '',
  browserWorkerModel: '',
  browserWorkerMaxOutputTokens: 4096,
  browserWorkerSoftTokenLimit: 96_000,
  browserWorkerHardTokenLimit: 128_000,
  browserWorkerMaxRollovers: 4,
  browserWorkerMaxSteps: 32,
  browserWorkerMaxToolCalls: 40,
  browserWorkerMaxNoProgressActions: 8,
  browserWorkerMaxRepeatedFailures: 3,
  browserWorkerTaskTimeoutMs: 180_000,
  browserParentMaxDelegationsPerTurn: 8,
  browserParentMaxUnsuccessfulDelegationsPerTurn: 2,
  browserWorkerActionHistoryLimit: 32,
  browserWorkerResultMaxBytes: 8192,
  browserWorkerMaxObservationElements: 200,
  browserWorkerMaxObservationTextChars: 24_000,
  browserWorkerMaxExtractionChars: 24_000,
  browserWorkerMaxNetworkEntries: 100,
  browserWorkerMaxNetworkPreviewChars: 16_000,
} as const

export const INERT_BROWSER_TASK_RUNNER: BrowserTaskRunner = {
  run: () => Promise.reject(new Error('Browser task runner must not execute in this test.')),
}

export const INERT_ARTIFACT_DELIVERY = {
  deliverGranted: () => Promise.reject(new Error('Artifact delivery must not execute in this test.')),
} as unknown as ArtifactDeliveryCoordinator
