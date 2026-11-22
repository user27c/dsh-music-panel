import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { defineConfig } from 'tsdown'

// Load `.css?raw` as string literals for inline style injection in DSH client bundle.
const rawCssPlugin = {
  name: 'raw-css',
  resolveId(source: string, importer?: string) {
    if (source.endsWith('?raw') && importer) {
      return resolve(dirname(importer), source)
    }
    return undefined
  },
  load(id: string) {
    if (id.endsWith('?raw')) {
      const filePath = id.slice(0, -4)
      return {
        code: `export default ${JSON.stringify(readFileSync(filePath, 'utf8'))}`,
        moduleType: 'js' as const,
      }
    }
    return undefined
  },
}

export default defineConfig([
  {
    entry: { index: 'src/host/index.ts' },
    outDir: 'lib',
    format: 'esm',
    fixedExtension: false,
    platform: 'node',
    target: 'es2024',
    dts: false,
    clean: true,
    deps: {
      neverBundle: [/^@deepseek-ai\//, 'flac-tagger', 'music-metadata', 'node-id3', 'pinyin-pro'],
    },
  },
  {
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    dts: false,
    clean: false,
    plugins: [rawCssPlugin],
    deps: {
      neverBundle: ['react', 'react/jsx-runtime', 'react-dom'],
    },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: 'window.__ModuleLoader__.load({ id: "dsh-music-panel", factory: (require) => {',
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
