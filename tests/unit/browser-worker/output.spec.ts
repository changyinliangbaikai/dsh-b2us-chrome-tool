import { describe, expect, it } from 'vitest'
import {
  BROWSER_WORKER_OUTPUT_SCHEMA,
  validateBrowserWorkerResult,
} from '../../../src/browser-worker/output.js'

const valid = {
  status: 'completed',
  summary: 'The requested page operation completed.',
  currentUrl: 'https://example.test/done',
  completedActions: ['Opened the page', 'Clicked Submit'],
  needsUserDecision: false,
  nextStep: 'No further browser action is required.',
  sideEffects: 'confirmed',
} as const

describe('Browser Worker structured output', () => {
  it('declares a closed object schema and accepts one bounded compact result', () => {
    expect(BROWSER_WORKER_OUTPUT_SCHEMA).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['status', 'summary', 'needsUserDecision'],
    })
    expect(validateBrowserWorkerResult(valid, 8192)).toEqual(valid)
  })

  it.each([
    { ...valid, extra: 'not allowed' },
    { ...valid, status: 'unknown' },
    { ...valid, summary: 7 },
  ])('rejects structurally invalid values %#', (value) => {
    expect(() => validateBrowserWorkerResult(value, 8192)).toThrow('structured schema')
  })

  it('normalizes oversized, unsafe, and secret-bearing fields without losing the outcome', () => {
    const artifactId = '77b35f6e-5e62-4a96-8e11-d067477838d3'
    const locatorId = '97b35f6e-5e62-4a96-8e11-d067477838d4'
    const { sideEffects: _sideEffects, ...validWithoutSideEffects } = valid
    const result = validateBrowserWorkerResult({
      ...validWithoutSideEffects,
      summary: '<div>raw DOM</div>',
      currentUrl: 'https://person:password@example.test/done?token=abc&view=ok',
      completedActions: [
        'x'.repeat(201),
        'Contact person@example.test password=visible Bearer abc.def',
        ...Array.from({ length: 20 }, (_, index) => `Action ${index}`),
      ],
      nextStep: '<script>unsafe</script>',
      artifacts: [
        { artifactId, purpose: 'x'.repeat(130) },
        { artifactId: 'not-an-id', purpose: 'ignored' },
      ],
      locatorClaims: [
        { locatorId, purpose: 'save control' },
        { locatorId: 'invented', purpose: 'ignored' },
      ],
    }, 8192)

    expect(result).toMatchObject({
      status: 'completed',
      summary: '[REDACTED_UNSAFE_CONTENT]',
      sideEffects: 'possible',
      nextStep: '[REDACTED_UNSAFE_CONTENT]',
    })
    expect(result.currentUrl).not.toContain('person')
    expect(result.currentUrl).not.toContain('abc')
    expect(result.completedActions).toHaveLength(12)
    expect(result.completedActions?.[0]).toHaveLength(200)
    expect(result.completedActions?.[1]).toContain('[REDACTED_EMAIL]')
    expect(result.completedActions?.[1]).toContain('password=[REDACTED]')
    expect(result.completedActions?.[1]).toContain('Bearer [REDACTED]')
    expect(result.artifacts).toEqual([{ artifactId, purpose: 'x'.repeat(120) }])
    expect(result.locatorClaims).toEqual([{ locatorId, purpose: 'save control' }])
  })

  it('coerces inconsistent completion and user-decision states conservatively', () => {
    expect(validateBrowserWorkerResult({
      ...valid,
      status: 'needs_user_input',
      needsUserDecision: false,
    }, 8192)).toMatchObject({ status: 'blocked', needsUserDecision: false })
    expect(validateBrowserWorkerResult({
      ...valid,
      needsUserDecision: true,
      question: 'Which account should be used?',
    }, 8192)).toMatchObject({
      status: 'needs_user_input',
      needsUserDecision: true,
      question: 'Which account should be used?',
    })
    expect(validateBrowserWorkerResult({
      ...valid,
      needsUserDecision: true,
      question: '   ',
    }, 8192)).toMatchObject({ status: 'blocked', needsUserDecision: false })
    expect(validateBrowserWorkerResult({
      ...valid,
      unmetRequirements: ['Screenshot was not created.'],
    }, 8192)).toMatchObject({ status: 'blocked' })
  })

  it('drops unusable optional fields and redacts Chinese secret assignments', () => {
    const result = validateBrowserWorkerResult({
      status: 'failed',
      summary: ' 密码：visible ',
      currentUrl: 'file:///tmp/private',
      completedActions: ['', '   '],
      needsUserDecision: false,
      question: '',
      nextStep: '',
      artifacts: [{ artifactId: 'bad', purpose: '' }],
      locatorClaims: [{ locatorId: 'bad', purpose: '' }],
      unmetRequirements: [],
      sideEffects: 'none',
    }, 8192)
    expect(result).toEqual({
      status: 'failed',
      summary: '密码：[REDACTED]',
      needsUserDecision: false,
      sideEffects: 'none',
    })
    expect(validateBrowserWorkerResult({
      status: 'failed',
      summary: '   ',
      currentUrl: 'not a URL',
      needsUserDecision: false,
    }, 8192).summary).toContain('no usable summary')
    expect(validateBrowserWorkerResult({
      status: 'failed',
      summary: 'No URL.',
      currentUrl: '\u0000  ',
      needsUserDecision: false,
    }, 8192)).not.toHaveProperty('currentUrl')
  })

  it('compacts a large valid outcome to the byte budget and rejects only an impossible budget', () => {
    const artifacts = Array.from({ length: 16 }, (_, index) => ({
      artifactId: `77b35f6e-5e62-4a96-8e11-d067477838${index.toString().padStart(2, '0')}`,
      purpose: `artifact-${index}-${'x'.repeat(100)}`,
    }))
    const result = validateBrowserWorkerResult({
      ...valid,
      summary: 'x'.repeat(1200),
      question: 'q'.repeat(500),
      completedActions: Array.from({ length: 12 }, () => 'a'.repeat(200)),
      unmetRequirements: Array.from({ length: 12 }, () => 'u'.repeat(200)),
      artifacts,
    }, 1024)
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(1024)
    const withArtifact = validateBrowserWorkerResult({
      ...valid,
      completedActions: Array.from({ length: 12 }, () => 'a'.repeat(200)),
      artifacts: [artifacts[0]],
    }, 800)
    expect(withArtifact.artifacts).toHaveLength(1)
    const withLocator = validateBrowserWorkerResult({
      ...valid,
      completedActions: Array.from({ length: 12 }, () => 'a'.repeat(200)),
      locatorClaims: [{
        locatorId: '97b35f6e-5e62-4a96-8e11-d067477838d4', purpose: 'save control',
      }],
    }, 800)
    expect(withLocator.locatorClaims).toHaveLength(1)
    const boundedLocators = validateBrowserWorkerResult({
      ...valid,
      summary: 'x'.repeat(1200),
      completedActions: Array.from({ length: 12 }, () => 'a'.repeat(200)),
      locatorClaims: Array.from({ length: 16 }, (_, index) => ({
        locatorId: `97b35f6e-5e62-4a96-8e11-d067477838${index.toString().padStart(2, '0')}`,
        purpose: `locator-${index}-${'x'.repeat(100)}`,
      })),
    }, 800)
    expect(boundedLocators.locatorClaims?.length ?? 0).toBeLessThan(16)
    const fallback = validateBrowserWorkerResult({
      ...valid,
      summary: 'x'.repeat(1200),
    }, 180)
    expect(fallback).toMatchObject({
      status: 'failed',
      summary: expect.stringContaining('safe transfer budget'),
    })
    expect(() => validateBrowserWorkerResult(valid, 32))
      .toThrow('byte budget is too small')
  })
})
