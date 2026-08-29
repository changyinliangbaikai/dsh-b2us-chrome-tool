import type { ContentFindResult, ContentObserveResult, ElementDescriptor } from '../types.js'
import { ExtensionError } from '../shared/errors.js'
import { integerField, stringField } from '../shared/payload.js'
import {
  accessibleName,
  boundedVisiblePageText,
  collectInteractiveElements,
  elementType,
  isDisabled,
  roleFor,
} from './dom-utils.js'
import { ElementRegistry } from './element-registry.js'
import { isSensitiveElement } from './sensitive.js'

export function observeDocument(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): ContentObserveResult {
  const maxElements = integerField(payload, 'maxElements', {
    optional: true,
    min: 1,
    max: 1000,
  }) ?? 300
  const maxTextChars = integerField(payload, 'maxTextChars', {
    optional: true,
    min: 0,
    max: 100_000,
  }) ?? 20_000
  const snapshotId = registry.beginSnapshot()
  const elements = collectInteractiveElements(maxElements)
    .map((element, index) => describeElement(element, registry.register(element, index)))
  return {
    snapshotId,
    text: boundedVisiblePageText(maxTextChars),
    elements,
  }
}

export function findDocumentElements(
  registry: ElementRegistry,
  payload: Record<string, unknown>,
): ContentFindResult {
  const query = stringField(payload, 'query', { maxLength: 500 }) ?? ''
  if (normalize(query).length === 0) {
    throw new ExtensionError('INVALID_PAYLOAD', 'query must contain a non-whitespace character.')
  }
  const maxResults = integerField(payload, 'maxResults', { optional: true, min: 1, max: 50 }) ?? 20
  const roles = roleFilter(payload.roles)
  const terms = normalize(query).split(' ').filter(Boolean)
  const candidates = collectInteractiveElements(1000)
    .map((element, index) => ({ element, index, score: matchScore(element, query, terms, roles) }))
    .filter(candidate => candidate.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, maxResults)
  const snapshotId = registry.beginSnapshot()
  return {
    snapshotId,
    elements: candidates.map(({ element }, index) => (
      describeElement(element, registry.register(element, index))
    )),
  }
}

export function describeElement(element: Element, ref: string): ElementDescriptor {
  const rect = element.getBoundingClientRect()
  const sensitive = isSensitiveElement(element)
  const value = valueOf(element)
  const type = elementType(element)
  const checked = checkedState(element)
  return {
    ref,
    role: roleFor(element),
    name: accessibleName(element),
    tag: element.tagName.toLowerCase(),
    ...(type === undefined ? {} : { type }),
    disabled: isDisabled(element),
    ...(checked === undefined ? {} : { checked }),
    ...(
      sensitive
        ? { sensitive: true, filled: value.length > 0 }
        : { sensitive: false, ...(value.length === 0 ? {} : { value: value.slice(0, 1000) }) }
    ),
    rect: {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  }
}

function roleFilter(value: unknown): ReadonlySet<string> | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 20
    || !value.every(item => typeof item === 'string' && item.length > 0 && item.length <= 100)) {
    throw new ExtensionError('INVALID_PAYLOAD', 'roles must be an array of strings with at most 20 entries.')
  }
  return new Set(value.map(item => normalize(item)))
}

function matchScore(
  element: Element,
  rawQuery: string,
  terms: readonly string[],
  roles: ReadonlySet<string> | undefined,
): number {
  const role = normalize(roleFor(element))
  if (roles !== undefined && !roles.has(role)) return 0
  const name = normalize(accessibleName(element))
  const haystack = `${role} ${name} ${normalize(element.tagName)}`
  const query = normalize(rawQuery)
  let score = name === query ? 1000 : name.includes(query) ? 500 : 0
  for (const [index, term] of terms.entries()) {
    const weight = terms.length - index
    if (name.includes(term)) score += 50 * weight
    else if (haystack.includes(term)) score += 10 * weight
  }
  return score
}

function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/\s+/g, ' ').trim()
}

function valueOf(element: Element): string {
  if (
    element instanceof HTMLInputElement
    || element instanceof HTMLTextAreaElement
    || element instanceof HTMLSelectElement
  ) return element.value
  return ''
}

function checkedState(element: Element): boolean | undefined {
  if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
    return element.checked
  }
  const ariaChecked = element.getAttribute('aria-checked')
  if (ariaChecked === 'true') return true
  if (ariaChecked === 'false') return false
  return undefined
}
