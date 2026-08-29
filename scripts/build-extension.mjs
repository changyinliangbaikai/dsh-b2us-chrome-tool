import { copyFile, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const sourceRoot = join(projectRoot, 'src', 'extension')
const staticRoot = join(projectRoot, 'extension')
const outputRoot = join(staticRoot, 'dist')

await rm(outputRoot, { recursive: true, force: true })
await mkdir(outputRoot, { recursive: true })

const shared = {
  bundle: true,
  target: 'chrome125',
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'info',
}

await build({
  ...shared,
  entryPoints: {
    background: join(sourceRoot, 'background', 'index.ts'),
    popup: join(sourceRoot, 'popup', 'index.ts'),
  },
  outdir: outputRoot,
  format: 'esm',
})

await build({
  ...shared,
  entryPoints: { content: join(sourceRoot, 'content', 'index.ts') },
  outdir: outputRoot,
  format: 'iife',
})

await Promise.all(
  ['manifest.json', 'popup.html', 'popup.css'].map(filename => (
    copyFile(join(staticRoot, filename), join(outputRoot, filename))
  )),
)
