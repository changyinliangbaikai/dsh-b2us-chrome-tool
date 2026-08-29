import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { BrowserService } from '../services/browser-service.js'
import {
  assertRange,
  callOptions,
  jsonOutput,
  sessionParameter,
  tabIdParameter,
} from './common.js'

export interface PageObservationLimits {
  maxElements: number
  maxTextChars: number
  maxExtractionChars: number
}

export function createPageObservationTools(
  service: BrowserService,
  limits: PageObservationLimits,
): ToolDefinition[] {
  const maxFindResults = Math.min(limits.maxElements, 50)
  return [
    defineTool({
      name: 'browser_page_observe',
      description: 'Read a compact, accessibility-oriented snapshot of a tab. It returns opaque element refs for later click, type, select, scroll, wait, or extract calls. Sensitive field values are never returned.',
      parameters: {
        ...tabIdParameter,
        maxElements: { type: 'integer', description: 'Maximum interactive elements to return.' },
        maxTextChars: { type: 'integer', description: 'Maximum visible-text characters to return per frame.' },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        assertRange(args.maxElements, 'maxElements', 1, limits.maxElements)
        assertRange(args.maxTextChars, 'maxTextChars', 0, limits.maxTextChars)
        return service.call('page.observe', {
          tabId: args.tabId,
          maxElements: args.maxElements ?? limits.maxElements,
          maxTextChars: args.maxTextChars ?? limits.maxTextChars,
        }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_page_find',
      description: 'Search interactive elements inside the page runtime and return only ranked semantic matches with fresh opaque refs. Prefer this over a broad observation when the target can be named.',
      parameters: {
        ...tabIdParameter,
        query: { type: 'string', required: true, description: 'Natural-language element name or role terms.' },
        roles: { type: 'array', items: { type: 'string' }, description: 'Optional exact ARIA roles to keep.' },
        maxResults: { type: 'integer', description: 'Maximum ranked matches to return.' },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        if (args.query.trim().length === 0 || args.query.length > 500) {
          throw new TypeError('query must contain between 1 and 500 characters.')
        }
        if ((args.roles?.length ?? 0) > 20 || args.roles?.some(role => role.length === 0 || role.length > 100)) {
          throw new TypeError('roles must contain at most 20 non-empty strings of at most 100 characters.')
        }
        assertRange(args.maxResults, 'maxResults', 1, maxFindResults)
        return service.call('page.find', {
          tabId: args.tabId,
          query: args.query,
          roles: args.roles,
          maxResults: args.maxResults ?? maxFindResults,
        }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_page_wait',
      description: 'Wait for an observed element state or visible text in a Chrome tab. Re-observe after navigation because old element refs become stale.',
      parameters: {
        ...tabIdParameter,
        timeoutMs: { type: 'integer', description: 'Maximum wait in milliseconds.' },
        ref: { type: 'string', description: 'Opaque element ref from browser_page_observe.' },
        state: {
          type: 'string',
          enum: ['attached', 'visible', 'hidden', 'detached'],
          description: 'Element state to await when ref is supplied.',
        },
        text: { type: 'string', description: 'Visible text to await.' },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        assertRange(args.timeoutMs, 'timeoutMs', 1, 60_000)
        if (args.state !== undefined && args.ref === undefined) {
          throw new TypeError('state requires ref.')
        }
        if (args.ref === undefined && args.text === undefined) {
          throw new TypeError('Provide ref or text to wait for.')
        }
        return service.call('page.wait', {
          tabId: args.tabId,
          timeoutMs: args.timeoutMs,
          ref: args.ref,
          state: args.state,
          text: args.text,
        }, exec, callOptions(
          args.sessionId,
          args.timeoutMs === undefined ? undefined : args.timeoutMs + 1_000,
        ))
      },
    }),
    defineTool({
      name: 'browser_page_extract',
      description: 'Extract text, a non-sensitive value, or selected attributes from a page or one observed element.',
      parameters: {
        ...tabIdParameter,
        ref: { type: 'string', description: 'Optional opaque element ref; omit to extract from the document.' },
        mode: {
          type: 'string',
          enum: ['text', 'value', 'attributes'],
          description: 'Extraction mode. Defaults to text.',
        },
        attributeNames: {
          type: 'array',
          items: { type: 'string' },
          description: 'Attribute names to return when mode is attributes.',
        },
        maxChars: { type: 'integer', description: 'Maximum returned characters for text or value mode.' },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        if (args.mode === 'attributes' && (args.attributeNames?.length ?? 0) === 0) {
          throw new TypeError('attributeNames is required when mode is attributes.')
        }
        assertRange(args.maxChars, 'maxChars', 1, limits.maxExtractionChars)
        return service.call('page.extract', {
          tabId: args.tabId,
          ref: args.ref,
          mode: args.mode,
          attributeNames: args.attributeNames,
          maxChars: args.maxChars ?? limits.maxExtractionChars,
        }, exec, callOptions(args.sessionId))
      },
    }),
  ]
}
