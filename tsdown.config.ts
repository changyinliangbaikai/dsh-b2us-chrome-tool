import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { defineConfig, type UserConfig } from 'tsdown'

const PACKAGE_ID = 'dsh-auto-chrome-tool'
const INLINE_CSS_PREFIX = '\0dsh-auto-chrome-tool-css:'
const INLINE_CSS_SUFFIX = '.mjs'

function sourceAssetPath(source: string, importer: string): string {
  const emitted = resolve(dirname(importer), source)
  if (existsSync(emitted)) return emitted
  const marker = `${resolve('lib/types')}/`
  if (!emitted.startsWith(marker)) return emitted
  return resolve('src', emitted.slice(marker.length))
}

const hostExternals = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-host-webserver',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-subagent',
  '@deepseek-ai/dsh-subagent-spawn-in-process',
  '@deepseek-ai/dsh-token-meter',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/schemastery',
  'fflate',
]

const hostBundle: UserConfig = {
  name: PACKAGE_ID,
  entry: ['lib/types/index.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2023',
  dts: false,
  sourcemap: true,
  clean: false,
  deps: { neverBundle: hostExternals },
}

const clientBundle: UserConfig = {
  name: `${PACKAGE_ID}/client`,
  entry: { client: 'lib/types/client/index.js' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  target: 'es2023',
  fixedExtension: false,
  dts: false,
  sourcemap: true,
  clean: false,
  deps: {
    neverBundle: (specifier: string) => specifier === 'react'
      || specifier === 'react-dom'
      || specifier === 'react/jsx-runtime',
  },
  plugins: [{
    name: 'dsh-auto-chrome-tool-inline-css',
    resolveId(source: string, importer: string | undefined) {
      if (!source.endsWith('.css?inline')) return null
      const stylesheet = source.slice(0, -'?inline'.length)
      const path = importer === undefined ? stylesheet : sourceAssetPath(stylesheet, importer)
      return INLINE_CSS_PREFIX + path + INLINE_CSS_SUFFIX
    },
    async load(id: string) {
      if (!id.startsWith(INLINE_CSS_PREFIX)) return null
      const path = id.slice(INLINE_CSS_PREFIX.length, -INLINE_CSS_SUFFIX.length)
      this.addWatchFile(path)
      return `export default ${JSON.stringify(await readFile(path, 'utf8'))};`
    },
  }],
  outputOptions: {
    entryFileNames: 'client.js',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_ID)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
  },
}

export default defineConfig([hostBundle, clientBundle])
