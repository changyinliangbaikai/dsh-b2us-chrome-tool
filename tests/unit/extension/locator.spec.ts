// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest'
import { ElementRegistry } from '../../../src/extension/content/element-registry.js'
import { createElementLocator } from '../../../src/extension/content/locator.js'

beforeEach(() => { document.body.innerHTML = '' })

function registered(element: Element): { registry: ElementRegistry; ref: string } {
  const registry = new ElementRegistry()
  registry.beginSnapshot()
  return { registry, ref: registry.register(element, 0) }
}

describe('live DOM verified locator generation', () => {
  it('prefers stable test attributes and verifies CSS and XPath uniqueness', () => {
    const button = document.createElement('button')
    button.dataset.testid = 'save-profile'
    button.name = 'save'
    document.body.append(button)
    const { registry, ref } = registered(button)
    const result = createElementLocator(registry, { ref })

    expect(result).toMatchObject({
      scope: 'document',
      recommended: {
        type: 'css', value: 'button[data-testid="save-profile"]',
        matchCount: 1, verified: true, stability: 'high', strategy: 'test-attribute',
      },
      limitations: [],
    })
    expect(result.candidates.some(candidate => candidate.type === 'xpath')).toBe(true)
    for (const candidate of result.candidates) {
      if (candidate.type === 'css') {
        expect(document.querySelectorAll(candidate.value)).toHaveLength(1)
        expect(document.querySelector(candidate.value)).toBe(button)
      } else {
        const match = document.evaluate(
          candidate.value, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE,
        ).singleNodeValue
        expect(match).toBe(button)
      }
    }
  })

  it('escapes quoted attributes and falls back from dynamic ids to a structural selector', () => {
    const quoted = document.createElement('button')
    quoted.setAttribute('data-testid', 'save "draft" Bob\'s')
    document.body.append(quoted)
    const quotedRef = registered(quoted)
    const quotedResult = createElementLocator(quotedRef.registry, { ref: quotedRef.ref })
    expect(quotedResult.candidates.every(candidate => candidate.matchCount === 1)).toBe(true)

    const dynamic = document.createElement('a')
    dynamic.id = 'account-1234567890-deadbeefcafebabe'
    dynamic.setAttribute('data-testid', 'token=must-not-leave-page')
    document.body.append(dynamic)
    const dynamicRef = registered(dynamic)
    const dynamicResult = createElementLocator(dynamicRef.registry, {
      ref: dynamicRef.ref, formats: ['css'],
    })
    expect(dynamicResult.recommended.strategy).toBe('structural')
    expect(dynamicResult.recommended.value).not.toContain(dynamic.id)
    expect(document.querySelector(dynamicResult.recommended.value)).toBe(dynamic)
  })

  it('returns an outer-to-inner host chain for open Shadow DOM and never fakes XPath', () => {
    const host = document.createElement('checkout-shell')
    host.id = 'checkout'
    document.body.append(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const button = document.createElement('button')
    button.dataset.testid = 'confirm-order'
    shadow.append(button)
    const { registry, ref } = registered(button)
    const result = createElementLocator(registry, { ref, formats: ['css', 'xpath'] })

    expect(result).toMatchObject({
      scope: 'shadow-root',
      limitations: ['XPATH_UNAVAILABLE_IN_SHADOW_ROOT'],
      shadowPath: [{ type: 'css', verified: true, matchCount: 1 }],
    })
    expect(result.candidates.every(candidate => candidate.type === 'css')).toBe(true)
    expect(document.querySelector(result.shadowPath?.[0]?.value ?? '')).toBe(host)
    expect(shadow.querySelector(result.recommended.value)).toBe(button)
    expect(() => createElementLocator(registry, { ref, formats: ['xpath'] }))
      .toThrow('request CSS')
  })

  it('validates requested formats and rejects unsupported DOM roots', () => {
    const button = document.createElement('button')
    document.body.append(button)
    const { registry, ref } = registered(button)
    for (const formats of [[], ['css', 'css'], ['aria'], 'css']) {
      expect(() => createElementLocator(registry, { ref, formats }))
        .toThrow('formats must contain unique')
    }
    const fragment = document.createDocumentFragment()
    const detached = document.createElement('button')
    fragment.append(detached)
    const fake = { resolve: () => detached } as unknown as ElementRegistry
    expect(() => createElementLocator(fake, { ref: 'opaque' }))
      .toThrow('supported DOM root')
  })
})
