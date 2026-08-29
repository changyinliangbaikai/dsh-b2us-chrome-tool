import { ARTIFACT_KINDS } from '../domain/artifacts.js'
import {
  LOCATOR_FORMATS,
  LOCATOR_LIMITATIONS,
  LOCATOR_STABILITIES,
  LOCATOR_STRATEGIES,
} from '../domain/locators.js'

export const ARTIFACT_CLAIM_SPEC = {
  type: 'object', additionalProperties: false,
  properties: {
    artifactId: { type: 'string', required: true },
    purpose: { type: 'string', required: true },
  },
} as const

export const RESOLVED_ARTIFACT_SPEC = {
  type: 'object', additionalProperties: false,
  properties: {
    purpose: { type: 'string', required: true },
    id: { type: 'string', required: true },
    kind: { type: 'string', enum: ARTIFACT_KINDS, required: true },
    mimeType: { type: 'string', required: true },
    byteLength: { type: 'number', required: true },
    suggestedName: { type: 'string', required: true },
  },
} as const

export const DELIVERY_RESULT_SPEC = {
  type: 'object', additionalProperties: false,
  properties: {
    purpose: { type: 'string', required: true },
    artifactId: { type: 'string' },
    required: { type: 'boolean', required: true },
    status: { type: 'string', enum: ['delivered', 'failed'], required: true },
    relativePath: { type: 'string' },
    path: { type: 'string' },
    errorCode: { type: 'string' },
    message: { type: 'string' },
  },
} as const

export const LOCATOR_CLAIM_SPEC = {
  type: 'object', additionalProperties: false,
  properties: {
    locatorId: { type: 'string', required: true },
    purpose: { type: 'string', required: true },
  },
} as const

const LOCATOR_CANDIDATE_SPEC = {
  type: 'object', additionalProperties: false,
  properties: {
    type: { type: 'string', enum: LOCATOR_FORMATS, required: true },
    value: { type: 'string', required: true },
    matchCount: { type: 'number', required: true },
    verified: { type: 'boolean', required: true },
    stability: { type: 'string', enum: LOCATOR_STABILITIES, required: true },
    strategy: { type: 'string', enum: LOCATOR_STRATEGIES, required: true },
  },
} as const

export const RESOLVED_LOCATOR_SPEC = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    purpose: { type: 'string', required: true },
    frame: {
      type: 'object', additionalProperties: false, required: true,
      properties: {
        frameId: { type: 'number', required: true },
        parentFrameId: { type: 'number', required: true },
        url: { type: 'string', required: true },
        origin: { type: 'string', required: true },
        isMainFrame: { type: 'boolean', required: true },
      },
    },
    scope: { type: 'string', enum: ['document', 'shadow-root'], required: true },
    recommended: { ...LOCATOR_CANDIDATE_SPEC, required: true },
    candidates: { type: 'array', items: LOCATOR_CANDIDATE_SPEC, required: true },
    shadowPath: { type: 'array', items: LOCATOR_CANDIDATE_SPEC },
    limitations: {
      type: 'array', items: { type: 'string', enum: LOCATOR_LIMITATIONS }, required: true,
    },
  },
} as const
