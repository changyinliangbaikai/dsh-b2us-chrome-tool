// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest'
import { ElementRegistry } from '../../../src/extension/content/element-registry.js'
import { extractPage } from '../../../src/extension/content/interactions.js'
import { observeDocument } from '../../../src/extension/content/observer.js'

beforeEach(() => {
  document.body.innerHTML = ''
})

function pageText(value: string): void {
  Object.defineProperty(document.body, 'innerText', {
    configurable: true,
    value,
  })
}

describe('bounded visible page text', () => {
  it('collapses repeated noise and preserves meaningful content after it', () => {
    pageText(`${Array.from({ length: 500 }, () => 'cb53ea86').join(' ')} 每日签到 签到成功`)
    const observed = observeDocument(new ElementRegistry(), {
      maxElements: 1, maxTextChars: 200,
    })
    expect(observed.text.match(/cb53ea86/g)).toHaveLength(3)
    expect(observed.text).toContain('每日签到 签到成功')
    expect(extractPage(new ElementRegistry(), { mode: 'text', maxChars: 200 }))
      .toEqual({ mode: 'text', text: observed.text })
  })

  it('caps non-consecutive repeated tokens and honors zero and partial budgets', () => {
    pageText(`${Array.from({ length: 12 }, (_, index) => `repeat separator${index}`).join(' ')} tail`)
    const text = observeDocument(new ElementRegistry(), {
      maxElements: 1, maxTextChars: 1_000,
    }).text
    expect(text.match(/repeat/g)).toHaveLength(8)
    expect(text).toContain('tail')
    expect(observeDocument(new ElementRegistry(), { maxElements: 1, maxTextChars: 0 }).text)
      .toBe('')
    pageText('abcdefgh')
    expect(observeDocument(new ElementRegistry(), { maxElements: 1, maxTextChars: 5 }).text)
      .toBe('abcde')
  })
})
