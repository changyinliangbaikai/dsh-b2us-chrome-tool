import { spawn, type ChildProcess } from 'node:child_process'

export const CHROME_EXTENSIONS_URL = 'chrome://extensions/'

export type ChromeProcessFactory = (
  executablePath: string,
  args: readonly string[],
) => ChildProcess

const spawnChrome: ChromeProcessFactory = (executablePath, args) => spawn(
  executablePath,
  [...args],
  { detached: true, stdio: 'ignore', windowsHide: true },
)

export async function openChromeExtensions(
  executablePath: string,
  factory: ChromeProcessFactory = spawnChrome,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let child: ChildProcess
    try {
      child = factory(executablePath, [CHROME_EXTENSIONS_URL])
    } catch (error) {
      reject(error)
      return
    }
    child.once('error', reject)
    child.once('spawn', () => {
      child.removeListener('error', reject)
      child.unref()
      resolve()
    })
  })
}
