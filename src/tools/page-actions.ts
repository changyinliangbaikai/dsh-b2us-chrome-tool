import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { BrowserService } from '../services/browser-service.js'
import {
  assertRange,
  callOptions,
  jsonOutput,
  screenshotOutput,
  sessionParameter,
  tabIdParameter,
} from './common.js'

const elementParameters = {
  ...tabIdParameter,
  ref: { type: 'string', required: true, description: 'Opaque element ref from browser_page_observe.' },
  ...sessionParameter,
} as const

export function createPageActionTools(service: BrowserService): ToolDefinition[] {
  return [
    defineTool({
      name: 'browser_page_click',
      description: 'Click one observed, interactable page element by opaque ref.',
      parameters: elementParameters,
      output: jsonOutput,
      async execute(args, exec) {
        return service.call('page.click', { tabId: args.tabId, ref: args.ref }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_page_click_named',
      description: 'Atomically find and click exactly one main-frame element by its full accessible name. Prefer this for named controls on frequently updating pages.',
      parameters: {
        ...tabIdParameter,
        name: { type: 'string', required: true, description: 'Exact full accessible name of the element.' },
        roles: { type: 'array', items: { type: 'string' }, description: 'Optional exact ARIA roles to keep.' },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        if (args.name.trim().length === 0 || args.name.length > 500) {
          throw new TypeError('name must contain between 1 and 500 characters.')
        }
        if ((args.roles?.length ?? 0) > 20
          || args.roles?.some(role => role.length === 0 || role.length > 100)) {
          throw new TypeError('roles must contain at most 20 non-empty strings of at most 100 characters.')
        }
        return service.call('page.clickNamed', {
          tabId: args.tabId,
          name: args.name,
          roles: args.roles,
        }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_page_type',
      description: 'Type text into an observed non-sensitive field. Password, OTP, and other secret fields are deliberately rejected.',
      parameters: {
        ...elementParameters,
        text: { type: 'string', required: true, description: 'Text to enter.' },
        clear: { type: 'boolean', description: 'Clear the current value before typing. Defaults to true.' },
      },
      output: jsonOutput,
      async execute(args, exec) {
        return service.call('page.type', {
          tabId: args.tabId,
          ref: args.ref,
          text: args.text,
          clear: args.clear,
        }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_page_select',
      description: 'Select exactly one option in an observed select element, by option value or visible label.',
      parameters: {
        ...elementParameters,
        value: { type: 'string', description: 'Option value to select.' },
        label: { type: 'string', description: 'Visible option label to select.' },
      },
      output: jsonOutput,
      async execute(args, exec) {
        if ((args.value === undefined) === (args.label === undefined)) {
          throw new TypeError('Provide exactly one of value or label.')
        }
        return service.call('page.select', {
          tabId: args.tabId,
          ref: args.ref,
          value: args.value,
          label: args.label,
        }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_page_scroll',
      description: 'Scroll the tab viewport, or bring an observed element into view. Supply ref or at least one coordinate/delta.',
      parameters: {
        ...tabIdParameter,
        ref: { type: 'string', description: 'Opaque element ref to bring into view.' },
        x: { type: 'number', description: 'Absolute horizontal scroll position.' },
        y: { type: 'number', description: 'Absolute vertical scroll position.' },
        deltaX: { type: 'number', description: 'Relative horizontal scroll delta.' },
        deltaY: { type: 'number', description: 'Relative vertical scroll delta.' },
        behavior: {
          type: 'string',
          enum: ['auto', 'smooth'],
          description: 'Browser scrolling behavior.',
        },
        ...sessionParameter,
      },
      output: jsonOutput,
      async execute(args, exec) {
        if ([args.ref, args.x, args.y, args.deltaX, args.deltaY].every(value => value === undefined)) {
          throw new TypeError('Provide ref or at least one scroll coordinate/delta.')
        }
        return service.call('page.scroll', {
          tabId: args.tabId,
          ref: args.ref,
          x: args.x,
          y: args.y,
          deltaX: args.deltaX,
          deltaY: args.deltaY,
          behavior: args.behavior,
        }, exec, callOptions(args.sessionId))
      },
    }),
    defineTool({
      name: 'browser_page_screenshot',
      description: 'Capture the visible area of a Chrome tab. The binary image is saved locally and the tool returns artifact metadata instead of base64 image data.',
      parameters: {
        ...tabIdParameter,
        format: { type: 'string', enum: ['png', 'jpeg'], description: 'Image format. Defaults to png.' },
        quality: { type: 'integer', description: 'JPEG quality from 0 to 100.' },
        ...sessionParameter,
      },
      output: screenshotOutput,
      async execute(args, exec) {
        assertRange(args.quality, 'quality', 0, 100)
        if (args.format !== 'jpeg' && args.quality !== undefined) {
          throw new TypeError('quality is only valid for jpeg screenshots.')
        }
        return service.screenshot({
          tabId: args.tabId,
          format: args.format,
          quality: args.quality,
        }, exec, callOptions(args.sessionId))
      },
    }),
  ]
}
