// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest'
import { ElementRegistry } from '../../../src/extension/content/element-registry.js'
import { extractPage, typeIntoElement } from '../../../src/extension/content/interactions.js'
import { observeDocument } from '../../../src/extension/content/observer.js'
import { isSensitiveElement } from '../../../src/extension/content/sensitive.js'

beforeEach(() => {
  document.body.innerHTML = ''
})

function visibleInput(type = 'text'): HTMLInputElement {
  const input = document.createElement('input')
  input.type = type
  input.style.opacity = '1'
  input.getBoundingClientRect = () => ({
    x: 1,
    y: 1,
    top: 1,
    left: 1,
    right: 101,
    bottom: 21,
    width: 100,
    height: 20,
    toJSON: () => ({}),
  })
  document.body.append(input)
  return input
}

describe('sensitive page fields', () => {
  it('reports an autofilled password only as sensitive + filled', () => {
    const password = visibleInput('password')
    password.value = 'must-never-leave-the-page'
    password.autocomplete = 'current-password'
    const result = observeDocument(new ElementRegistry(), {
      maxElements: 10,
      maxTextChars: 0,
    })

    expect(result.elements).toHaveLength(1)
    expect(result.elements[0]).toMatchObject({ sensitive: true, filled: true })
    expect(result.elements[0]).not.toHaveProperty('value')
    expect(JSON.stringify(result)).not.toContain(password.value)
  })

  it('classifies password, OTP, token, and CVV hints as sensitive', () => {
    const fields = [
      Object.assign(visibleInput(), { name: 'api_token' }),
      Object.assign(visibleInput(), { autocomplete: 'one-time-code' }),
      Object.assign(visibleInput(), { id: 'card-cvv' }),
      visibleInput('password'),
    ]
    expect(fields.every(field => isSensitiveElement(field))).toBe(true)
  })

  it('rejects both typing into and extracting the value of a sensitive field', () => {
    const password = visibleInput('password')
    password.value = 'already-autofilled'
    const registry = new ElementRegistry()
    registry.beginSnapshot()
    const ref = registry.register(password, 0)

    expect(() => typeIntoElement(registry, { ref, text: 'replacement' }))
      .toThrow('Typing into password or secret fields is prohibited')
    expect(() => extractPage(registry, { ref, mode: 'value' }))
      .toThrow('Reading password or secret values is prohibited')
    expect(password.value).toBe('already-autofilled')
  })

  it('still exposes and types ordinary form values', () => {
    const username = visibleInput('text')
    username.value = 'alice'
    const registry = new ElementRegistry()
    const observed = observeDocument(registry, { maxElements: 10, maxTextChars: 0 })
    expect(observed.elements[0]).toMatchObject({ sensitive: false, value: 'alice' })

    typeIntoElement(registry, {
      ref: observed.elements[0]?.ref,
      text: '@example.test',
      clear: false,
    })
    expect(username.value).toBe('alice@example.test')
  })
})
