// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest'
import { ElementRegistry } from '../../../src/extension/content/element-registry.js'
import { findDocumentElements } from '../../../src/extension/content/observer.js'

beforeEach(() => { document.body.innerHTML = '' })

function visibleButton(name: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.textContent = name
  button.style.opacity = '1'
  button.getBoundingClientRect = () => ({
    x: 1, y: 1, top: 1, left: 1, right: 101, bottom: 21,
    width: 100, height: 20, toJSON: () => ({}),
  })
  document.body.append(button)
  return button
}

describe('source-side semantic element search', () => {
  it('returns only ranked matches with refs from a fresh snapshot', () => {
    visibleButton('Cancel order')
    visibleButton('Submit order')
    visibleButton('Submit feedback')
    const registry = new ElementRegistry()
    const found = findDocumentElements(registry, {
      query: 'submit order', roles: ['button'], maxResults: 2,
    })
    expect(found.elements.map(element => element.name)).toEqual([
      'Submit order', 'Submit feedback',
    ])
    expect(found.elements.every(element => element.role === 'button')).toBe(true)
    expect(found.elements.every(element => element.ref.startsWith(`r_${found.snapshotId}_`))).toBe(true)
  })

  it('validates query, roles, and result bounds in the page runtime', () => {
    const registry = new ElementRegistry()
    expect(() => findDocumentElements(registry, {})).toThrow('query')
    expect(() => findDocumentElements(registry, { query: '   ' })).toThrow('non-whitespace')
    expect(() => findDocumentElements(registry, { query: 'x', roles: [1] }))
      .toThrow('roles must be an array of strings')
    expect(() => findDocumentElements(registry, { query: 'x', maxResults: 51 }))
      .toThrow('maxResults')
  })
})
