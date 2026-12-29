/** The native welcome page uses the same Vite entry for builds and live development. */
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

/**
 * Build the welcome renderer and its theme assets.
 * @param watch - Keep the last successful output available while watching input files.
 * @returns Resolves after the build or watcher starts.
 */
export async function buildWelcome(watch: boolean): Promise<void> {
  await build({
    configFile: false,
    plugins: [{
      name: 'desktop-shell-assets',
      buildStart() {
        for (const file of ['welcome.html', 'welcome.css', 'shell-theme.js']) {
          this.addWatchFile(fileURLToPath(new URL(`../renderer/${file}`, import.meta.url)))
        }
      },
      async writeBundle() {
        if (watch) await writeFile(new URL('../lib/welcome/.rebuilt', import.meta.url), '')
      },
      async generateBundle() {
        for (const name of ['design-platform.css', 'brand-font.css', 'montserrat-regular.woff2', 'montserrat-light.woff2', 'montserrat-medium.woff2', 'Montserrat-OFL.txt']) {
          const asset = new URL(`../../../packages/client/ui-theme/src/styles/${name}`, import.meta.url)
          this.addWatchFile(fileURLToPath(asset))
          this.emitFile({
            type: 'asset',
            fileName: name,
            source: await readFile(asset),
          })
        }
      },
    }],
    root: fileURLToPath(new URL('..', import.meta.url)),
    esbuild: { jsx: 'automatic' },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: 'lib/welcome',
      emptyOutDir: !watch,
      watch: watch ? {} : null,
      lib: {
        entry: 'src/client/welcome.tsx',
        formats: ['iife'],
        name: 'DesktopWelcome',
        fileName: () => 'welcome.js',
        cssFileName: 'welcome',
      },
    },
  })
}

if (import.meta.main) await buildWelcome(true)
