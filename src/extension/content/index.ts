import type { ContentCommand, ContentResponse } from '../types.js'
import { serializeExtensionError } from '../shared/errors.js'
import { ElementRegistry } from './element-registry.js'
import {
  clickElement,
  clickNamedElement,
  extractPage,
  scrollPage,
  selectOption,
  typeIntoElement,
  waitForPage,
} from './interactions.js'
import { findDocumentElements, observeDocument } from './observer.js'
import { createElementLocator } from './locator.js'

const registry = new ElementRegistry()

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (!isContentCommand(message)) return false
  void execute(message)
    .then(result => sendResponse({ ok: true, result } satisfies ContentResponse))
    .catch(error => {
      const serialized = serializeExtensionError(error)
      sendResponse({
        ok: false,
        error: { code: serialized.code, message: serialized.message },
      } satisfies ContentResponse)
    })
  return true
})

async function execute(command: ContentCommand): Promise<import('../../domain/json.js').JsonValue> {
  const payload = command.payload as Record<string, unknown>
  switch (command.action) {
    case 'page.observe': return observeDocument(registry, payload) as unknown as import('../../domain/json.js').JsonValue
    case 'page.find': return findDocumentElements(registry, payload) as unknown as import('../../domain/json.js').JsonValue
    case 'page.locator': return createElementLocator(registry, payload) as unknown as import('../../domain/json.js').JsonValue
    case 'page.click': return clickElement(registry, payload)
    case 'page.clickNamed': return clickNamedElement(registry, payload)
    case 'page.type': return typeIntoElement(registry, payload)
    case 'page.select': return selectOption(registry, payload)
    case 'page.scroll': return scrollPage(registry, payload)
    case 'page.wait': return waitForPage(registry, payload)
    case 'page.extract': return extractPage(registry, payload)
  }
}

function isContentCommand(value: unknown): value is ContentCommand {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<ContentCommand>
  return candidate.kind === 'content.command'
    && typeof candidate.action === 'string'
    && typeof candidate.payload === 'object'
    && candidate.payload !== null
}
