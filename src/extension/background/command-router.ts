import type { JsonValue } from '../../domain/json.js'
import { isBrowserAction, type BrowserAction } from '../../protocol/actions.js'
import { ExtensionError } from '../shared/errors.js'
import { FrameBroker } from './frame-broker.js'
import { NetworkManager } from './network-manager.js'
import { PageCommands } from './page-commands.js'
import { RefDirectory } from './ref-directory.js'
import { closeTab, listTabs, navigateTab, openTab } from './tab-commands.js'

export class CommandRouter {
  private readonly network = new NetworkManager()
  private readonly pages = new PageCommands(new FrameBroker(new RefDirectory()))

  async execute(
    action: BrowserAction,
    payload: Record<string, JsonValue>,
    signal: AbortSignal,
  ): Promise<JsonValue> {
    if (!isBrowserAction(action)) {
      throw new ExtensionError('UNSUPPORTED_ACTION', `Unsupported action: ${String(action)}`)
    }
    if (signal.aborted) throw new ExtensionError('CANCELLED', 'Command was cancelled.')
    const input = payload as Record<string, unknown>
    switch (action) {
      case 'tabs.list': return listTabs()
      case 'tabs.open': return openTab(input)
      case 'tabs.navigate': return navigateTab(input)
      case 'tabs.close': return closeTab(input)
      case 'page.observe': return this.pages.observe(input)
      case 'page.find': return this.pages.find(input)
      case 'page.locator': return this.pages.locator(input)
      case 'page.click': return this.pages.execute('page.click', input)
      case 'page.clickNamed': return this.pages.execute('page.clickNamed', input)
      case 'page.type': return this.pages.execute('page.type', input)
      case 'page.select': return this.pages.execute('page.select', input)
      case 'page.scroll': return this.pages.execute('page.scroll', input)
      case 'page.wait': return this.pages.execute('page.wait', input)
      case 'page.extract': return this.pages.execute('page.extract', input)
      case 'page.screenshot': return this.pages.screenshot(input)
      case 'network.start': return this.network.start(input)
      case 'network.stop': return this.network.stop(input)
      case 'network.list': return this.network.list(input)
      case 'network.body': return this.network.body(input)
    }
  }
}
