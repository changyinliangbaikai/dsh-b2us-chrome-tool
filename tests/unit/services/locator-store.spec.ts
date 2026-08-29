import { describe, expect, it } from 'vitest'
import type { BrowserTaskId } from '../../../src/browser-worker/state-store.js'
import type { JsonValue } from '../../../src/domain/json.js'
import type { VerifiedLocatorBundle, VerifiedLocatorCandidate } from '../../../src/domain/locators.js'
import { LocatorStore } from '../../../src/services/locator-store.js'

const OWNER = 'browser-task:locator-owner' as BrowserTaskId
const OTHER = 'browser-task:locator-other' as BrowserTaskId

function css(value = 'button[data-testid="save"]'): VerifiedLocatorCandidate {
  return {
    type: 'css', value, matchCount: 1, verified: true,
    stability: 'high', strategy: 'test-attribute',
  }
}

function xpath(value = '//button[@data-testid=\'save\']'): VerifiedLocatorCandidate {
  return {
    type: 'xpath', value, matchCount: 1, verified: true,
    stability: 'high', strategy: 'test-attribute',
  }
}

function bundle(overrides: Partial<VerifiedLocatorBundle> = {}): VerifiedLocatorBundle {
  const recommended = css()
  return {
    frame: {
      frameId: 0,
      parentFrameId: -1,
      url: 'https://user:pass@example.test/form?token=secret&view=ok',
      origin: 'https://example.test',
      isMainFrame: true,
    },
    scope: 'document',
    recommended,
    candidates: [recommended, xpath()],
    limitations: [],
    ...overrides,
  }
}

function invalid(value: unknown): void {
  expect(() => new LocatorStore().capture(value as JsonValue, OWNER))
    .toThrow('invalid verified locator bundle')
}

describe('trusted verified locator store', () => {
  it('captures opaque metadata, sanitizes frame URLs, and resolves only owned claims', () => {
    const store = new LocatorStore()
    expect(() => store.capture(bundle() as unknown as JsonValue, undefined))
      .toThrow('active Browser Worker')
    const captured = store.capture(bundle() as unknown as JsonValue, OWNER) as {
      locator: { id: string; formats: string[]; candidateCount: number; shadowDepth: number }
    }
    expect(captured.locator).toMatchObject({
      formats: ['css', 'xpath'], candidateCount: 2, shadowDepth: 0,
    })
    const claims = [
      { locatorId: captured.locator.id, purpose: 'save button' },
      { locatorId: captured.locator.id, purpose: 'save button' },
      { locatorId: captured.locator.id, purpose: 'submit control' },
      { locatorId: crypto.randomUUID(), purpose: 'fabricated' },
    ]
    expect(store.resolveOwnedClaims(OTHER, claims)).toEqual([])
    const resolved = store.resolveOwnedClaims(OWNER, claims)
    expect(resolved).toHaveLength(2)
    expect(resolved[0]).toMatchObject({
      id: captured.locator.id,
      purpose: 'save button',
      recommended: css(),
    })
    expect(resolved[0]?.frame.url).not.toContain('user')
    expect(resolved[0]?.frame.url).not.toContain('secret')
    expect(resolved[0]?.frame.url).toContain('view=ok')
    resolved[0]!.recommended.value = 'mutated'
    expect(store.resolveOwnedClaims(OWNER, claims)[0]?.recommended.value).toBe(css().value)
    store.releaseOwner(OTHER)
    store.releaseOwner(OWNER)
    expect(store.resolveOwnedClaims(OWNER, claims)).toEqual([])
  })

  it('accepts a child-frame bundle and an open Shadow Root chain', () => {
    const store = new LocatorStore()
    const child = bundle({
      frame: {
        frameId: 7, parentFrameId: 0, url: 'about:blank', origin: 'null', isMainFrame: false,
      },
      limitations: ['FRAME_LOCAL_SELECTOR'],
    })
    expect(store.capture(child as unknown as JsonValue, OWNER)).toMatchObject({
      locator: { frameId: 7, scope: 'document' },
    })
    const target = css('button[data-testid="confirm"]')
    const shadow = bundle({
      scope: 'shadow-root',
      recommended: target,
      candidates: [target],
      shadowPath: [css('checkout-shell[id="checkout"]')],
      limitations: ['XPATH_UNAVAILABLE_IN_SHADOW_ROOT'],
    })
    expect(store.capture(shadow as unknown as JsonValue, OWNER)).toMatchObject({
      locator: { scope: 'shadow-root', formats: ['css'], shadowDepth: 1 },
    })
  })

  it('rejects malformed root, frame, URL, scope, and limitation envelopes', () => {
    invalid(null)
    invalid({ ...bundle(), extra: true })
    invalid({ ...bundle(), frame: { ...bundle().frame, extra: true } })
    for (const frame of [
      { ...bundle().frame, frameId: 1.5 },
      { ...bundle().frame, frameId: -1 },
      { ...bundle().frame, parentFrameId: 1.5 },
      { ...bundle().frame, parentFrameId: -2 },
      { ...bundle().frame, isMainFrame: 'yes' },
      { ...bundle().frame, isMainFrame: false },
      { ...bundle().frame, url: 7 },
      { ...bundle().frame, origin: 7 },
      { ...bundle().frame, url: '' },
      { ...bundle().frame, url: `https://example.test/${'x'.repeat(20_001)}` },
      { ...bundle().frame, url: 'not-url' },
      { ...bundle().frame, url: 'file:///tmp/private' },
      { ...bundle().frame, origin: 'not-origin' },
    ]) invalid({ ...bundle(), frame })
    invalid({ ...bundle(), scope: 'closed-shadow-root' })
    invalid({ ...bundle(), limitations: 'none' })
    invalid({ ...bundle(), limitations: ['FRAME_LOCAL_SELECTOR', 'FRAME_LOCAL_SELECTOR'] })
    invalid({ ...bundle(), limitations: ['UNKNOWN'] })
    invalid({ ...bundle(), limitations: [
      'FRAME_LOCAL_SELECTOR', 'XPATH_UNAVAILABLE_IN_SHADOW_ROOT', 'UNKNOWN',
    ] })
    invalid({ ...bundle(), limitations: ['FRAME_LOCAL_SELECTOR'] })
    invalid({
      ...bundle(),
      frame: { frameId: 2, parentFrameId: 0, url: 'https://child.test', origin: 'https://child.test', isMainFrame: false },
    })
  })

  it('rejects malformed candidates and inconsistent shadow boundaries', () => {
    invalid({ ...bundle(), candidates: 'many' })
    invalid({ ...bundle(), candidates: [] })
    invalid({ ...bundle(), candidates: Array.from({ length: 9 }, (_, index) => css(`#x${index}`)) })
    for (const candidate of [
      null,
      { ...css(), extra: true },
      { ...css(), type: 'aria' },
      { ...css(), value: 7 },
      { ...css(), value: '' },
      { ...css(), value: 'x'.repeat(2049) },
      { ...css(), value: 'button\n' },
      { ...css(), matchCount: 2 },
      { ...css(), verified: false },
      { ...css(), stability: 'unknown' },
      { ...css(), strategy: 'text' },
    ]) invalid({ ...bundle(), candidates: [candidate], recommended: candidate })
    invalid({ ...bundle(), recommended: css('#other') })
    invalid({ ...bundle(), recommended: xpath('//button[@id="other"]') })
    invalid({ ...bundle(), recommended: { ...css(), stability: 'low' } })
    invalid({ ...bundle(), recommended: { ...css(), strategy: 'structural' } })
    invalid({ ...bundle(), candidates: [css(), css()] })
    invalid({ ...bundle(), shadowPath: [css('#host')] })
    invalid({ ...bundle(), scope: 'shadow-root', shadowPath: undefined })
    invalid({
      ...bundle(), scope: 'shadow-root', candidates: [xpath()], recommended: xpath(),
      shadowPath: [css('#host')],
    })
    invalid({ ...bundle(), scope: 'shadow-root', shadowPath: 'host' })
    invalid({ ...bundle(), scope: 'shadow-root', shadowPath: [] })
    invalid({
      ...bundle(), scope: 'shadow-root',
      shadowPath: Array.from({ length: 9 }, (_, index) => css(`#host-${index}`)),
    })
    invalid({ ...bundle(), scope: 'shadow-root', shadowPath: [xpath('//host')] })
  })
})
