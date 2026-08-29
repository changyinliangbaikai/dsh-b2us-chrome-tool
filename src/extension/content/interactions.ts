import type { JsonValue } from '../../domain/json.js'
import { ExtensionError, invariant } from '../shared/errors.js'
import {
  booleanField,
  enumField,
  integerField,
  numberField,
  stringField,
} from '../shared/payload.js'
import { boundedVisiblePageText, hitTest, isDisabled, isVisible } from './dom-utils.js'
import { ElementRegistry } from './element-registry.js'
import { findDocumentElements } from './observer.js'
import { isSensitiveAttribute, isSensitiveElement } from './sensitive.js'

export function clickElement(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): JsonValue {
  const ref = requiredRef(payload)
  const element = registry.resolve(ref)
  ensureInteractable(element)
  element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' })
  if (!hitTest(element)) {
    throw new ExtensionError('ELEMENT_NOT_INTERACTABLE', 'Element is covered by another element.')
  }
  if (!(element instanceof HTMLElement)) {
    throw new ExtensionError('ELEMENT_NOT_INTERACTABLE', 'Element cannot be clicked.')
  }
  element.focus({ preventScroll: true })
  element.click()
  return { clicked: true, ref }
}

/** Find one exact accessible name and click it before the page can run another task. */
export function clickNamedElement(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): JsonValue {
  const name = stringField(payload, 'name', { maxLength: 500 })?.trim() ?? ''
  if (name.length === 0) {
    throw new ExtensionError('INVALID_PAYLOAD', 'name must contain a non-whitespace character.')
  }
  const found = findDocumentElements(registry, {
    query: name,
    roles: payload.roles,
    maxResults: 50,
  })
  const normalized = normalizeName(name)
  const exact = found.elements.filter(element => normalizeName(element.name) === normalized)
  if (exact.length === 0) {
    throw new ExtensionError('ELEMENT_NOT_FOUND', 'No interactable element has that exact accessible name.')
  }
  if (exact.length > 1) {
    throw new ExtensionError('AMBIGUOUS_ELEMENT', 'More than one interactable element has that exact accessible name.')
  }
  const match = exact[0]
  invariant(match, 'ELEMENT_NOT_FOUND', 'No exact element match is available.')
  clickElement(registry, { ref: match.ref })
  return { clicked: true, name: match.name, role: match.role, tag: match.tag }
}

export function typeIntoElement(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): JsonValue {
  const ref = requiredRef(payload)
  const text = stringField(payload, 'text', { allowEmpty: true, maxLength: 100_000 }) ?? ''
  const clear = booleanField(payload, 'clear', true)
  const element = registry.resolve(ref)
  ensureInteractable(element)
  if (isSensitiveElement(element)) {
    throw new ExtensionError('SENSITIVE_FIELD', 'Typing into password or secret fields is prohibited.')
  }
  if (element instanceof HTMLInputElement) {
    if (element.type === 'file') {
      throw new ExtensionError('ELEMENT_NOT_INTERACTABLE', 'File inputs require explicit user action.')
    }
    setNativeValue(element, `${clear ? '' : element.value}${text}`)
  } else if (element instanceof HTMLTextAreaElement) {
    setNativeValue(element, `${clear ? '' : element.value}${text}`)
  } else if (element instanceof HTMLElement && element.isContentEditable) {
    element.focus({ preventScroll: true })
    element.textContent = `${clear ? '' : element.textContent ?? ''}${text}`
  } else {
    throw new ExtensionError('ELEMENT_NOT_INTERACTABLE', 'Element does not accept text input.')
  }
  element.dispatchEvent(new InputEvent('input', {
    bubbles: true,
    composed: true,
    inputType: 'insertText',
    data: text,
  }))
  element.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
  return { typed: true, ref }
}

export function selectOption(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): JsonValue {
  const ref = requiredRef(payload)
  const value = stringField(payload, 'value', { optional: true, allowEmpty: true })
  const label = stringField(payload, 'label', { optional: true, allowEmpty: true })
  if ((value === undefined) === (label === undefined)) {
    throw new ExtensionError('INVALID_PAYLOAD', 'Provide exactly one of value or label.')
  }
  const element = registry.resolve(ref)
  invariant(element instanceof HTMLSelectElement, 'ELEMENT_NOT_INTERACTABLE', 'Element is not a select.')
  ensureInteractable(element)
  const option = value !== undefined
    ? [...element.options].find(candidate => candidate.value === value)
    : [...element.options].find(candidate => candidate.label === label || candidate.text === label)
  invariant(option, 'INVALID_PAYLOAD', 'Requested option does not exist.')
  element.value = option.value
  element.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  element.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
  return { selected: true, ref, value: option.value }
}

export function scrollPage(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): JsonValue {
  const ref = stringField(payload, 'ref', { optional: true })
  const behavior = enumField(payload, 'behavior', ['auto', 'smooth'] as const, 'auto') ?? 'auto'
  if (ref) {
    const element = registry.resolve(ref)
    element.scrollIntoView({ behavior, block: 'center', inline: 'center' })
  } else {
    const x = numberField(payload, 'x', { optional: true })
    const y = numberField(payload, 'y', { optional: true })
    const deltaX = numberField(payload, 'deltaX', { optional: true })
    const deltaY = numberField(payload, 'deltaY', { optional: true })
    if (x !== undefined || y !== undefined) {
      scrollTo({ left: x ?? scrollX, top: y ?? scrollY, behavior })
    } else if (deltaX !== undefined || deltaY !== undefined) {
      scrollBy({ left: deltaX ?? 0, top: deltaY ?? 0, behavior })
    } else {
      throw new ExtensionError('INVALID_PAYLOAD', 'Provide ref, x/y, or deltaX/deltaY.')
    }
  }
  return { scrolled: true, x: Math.round(scrollX), y: Math.round(scrollY) }
}

export async function waitForPage(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): Promise<JsonValue> {
  const timeoutMs = integerField(payload, 'timeoutMs', {
    optional: true,
    min: 0,
    max: 60_000,
  }) ?? 10_000
  const ref = stringField(payload, 'ref', { optional: true })
  const text = stringField(payload, 'text', { optional: true, maxLength: 10_000 })
  const state = enumField(
    payload,
    'state',
    ['attached', 'visible', 'hidden', 'detached'] as const,
    ref ? 'visible' : undefined,
  )
  const started = performance.now()
  do {
    if (waitCondition(registry, ref, state, text)) {
      return { satisfied: true, elapsedMs: Math.round(performance.now() - started) }
    }
    await delay(100)
  } while (performance.now() - started < timeoutMs)
  throw new ExtensionError('TIMEOUT', 'Page wait condition timed out.')
}

export function extractPage(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): JsonValue {
  const maxChars = integerField(payload, 'maxChars', {
    optional: true,
    min: 1,
    max: 100_000,
  }) ?? 100_000
  const ref = stringField(payload, 'ref', { optional: true })
  const mode = enumField(
    payload,
    'mode',
    ['text', 'value', 'attributes'] as const,
    'text',
  ) ?? 'text'
  const element = ref ? registry.resolve(ref) : document.body
  invariant(element, 'ELEMENT_NOT_INTERACTABLE', 'Document body is not available.')
  if (mode === 'text') {
    return {
      mode,
      text: ref
        ? ((element as HTMLElement).innerText ?? element.textContent ?? '').slice(0, maxChars)
        : boundedVisiblePageText(maxChars),
    }
  }
  if (mode === 'value') {
    if (isSensitiveElement(element)) {
      throw new ExtensionError('SENSITIVE_FIELD', 'Reading password or secret values is prohibited.')
    }
    const value = element instanceof HTMLInputElement
      || element instanceof HTMLTextAreaElement
      || element instanceof HTMLSelectElement
      ? element.value
      : element.textContent ?? ''
    return { mode, value: value.slice(0, maxChars) }
  }
  const requested = payload.attributeNames
  if (requested !== undefined && (
    !Array.isArray(requested)
    || !requested.every(item => typeof item === 'string')
  )) throw new ExtensionError('INVALID_PAYLOAD', 'attributeNames must be an array of strings.')
  const names = (requested as string[] | undefined) ?? element.getAttributeNames()
  const attributes: Record<string, JsonValue> = {}
  for (const name of names.slice(0, 100)) {
    attributes[name] = isSensitiveAttribute(name)
      ? '[REDACTED]'
      : (element.getAttribute(name) ?? '')
  }
  return { mode, attributes }
}

function waitCondition(
  registry: ElementRegistry,
  ref: string | undefined,
  state: 'attached' | 'visible' | 'hidden' | 'detached' | undefined,
  text: string | undefined,
): boolean {
  if (text !== undefined && !(document.body?.innerText ?? '').includes(text)) return false
  if (!ref) return document.readyState === 'complete' || text !== undefined
  const element = registry.known(ref)
  if (state === 'detached') return !element?.isConnected
  if (state === 'hidden') return !element?.isConnected || !isVisible(element)
  if (state === 'attached') return Boolean(element?.isConnected)
  return Boolean(element?.isConnected && isVisible(element))
}

function ensureInteractable(element: Element): void {
  if (!isVisible(element) || isDisabled(element)) {
    throw new ExtensionError('ELEMENT_NOT_INTERACTABLE', 'Element is hidden or disabled.')
  }
}

function requiredRef(payload: Record<string, unknown>): string {
  return stringField(payload, 'ref', { maxLength: 200 }) ?? ''
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLInputElement
    ? HTMLInputElement.prototype
    : HTMLTextAreaElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  invariant(setter, 'ELEMENT_NOT_INTERACTABLE', 'Input value setter is unavailable.')
  element.focus({ preventScroll: true })
  setter.call(element, value)
}

function normalizeName(value: string): string {
  return value.toLocaleLowerCase().replace(/\s+/g, ' ').trim()
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
