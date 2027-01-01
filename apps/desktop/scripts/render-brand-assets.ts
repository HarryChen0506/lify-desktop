/** Render Lify's desktop and browser brand artwork from the editable application tile. */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { packIco, renderTrayIconEntries, TRAY_ICON_PATHS } from './render-tray-icon.ts'

const desktop = new URL('../', import.meta.url)
const webPublic = new URL('../../web/public/', import.meta.url)
const clientBrand = new URL('../../../packages/client/ui-primitives/src/client/assets/', import.meta.url)
const edge = 1024
const accent = '#25d6b4'
const darkTile = '#0a3547'
const lightTile = '#fff'
const gradient = 'url(#lify-ink)'
const lightInk = '#0f1115'
const darkInk = '#f9fafb'
const markViewBox = '120 120 784 784'

// The wordmark uses paths so the welcome window and installer share the same letterforms.
const wordmark = '<path d="M0 2h4.5v22H16v4H0z M19 9h4.5v19H19z M19 2h4.5v4.5H19z'
  + ' M30 9V7c0-4.4 2.6-7 7-7 1.6 0 3 .3 4.2.9l-1 3.5c-.9-.4-1.8-.6-2.8-.6-1.9 0-2.9 1-2.9 3V9h5v3.6h-5V28H30V12.6h-3.5V9z'
  + ' M43 9h4.8l4.7 12.8L57.4 9H62l-8.2 20.2c-1.5 3.8-3.4 5.6-7 5.6-1.5 0-3-.4-4.2-1.1l1.3-3.5c.8.5 1.6.7 2.5.7 1.5 0 2.4-.7 3.3-2.9z"/>'

function svg(width: number, height: number, contents: string, viewBox = `0 0 ${width} ${height}`): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">\n${contents}\n</svg>\n`
}

function insetMark(mark: string, x: number, y: number, size: number): string {
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 ${edge} ${edge}">${mark}</svg>`
}

function square(size: number, radius: number, fill: string): string {
  return `<rect width="${size}" height="${size}" rx="${radius}" fill="${fill}"/>`
}

function adaptiveArtwork(light: string, dark: string): string {
  return '<style>\n'
    + '.dark { display: none }\n'
    + '@media (prefers-color-scheme: dark) { .light { display: none } .dark { display: inline } }\n'
    + `</style><g class="light">${light}</g><g class="dark">${dark}</g>`
}

function tile(mark: string, inset: number, radius: number, fill: string, outline = ''): string {
  const size = edge - inset * 2
  return `<g transform="translate(${inset} ${inset})">${square(size, radius, fill)}${outline}${insetMark(mark, 0, 0, size)}</g>`
}

async function writePng(path: URL, document: string, scale = 1): Promise<void> {
  const png = await sharp(Buffer.from(document), { density: 72 * scale }).png().toBuffer()
  await writeFile(path, png)
}

async function renderDevelopmentIcon(document: string): Promise<void> {
  if (process.platform !== 'darwin') return
  const temporary = await mkdtemp(join(tmpdir(), 'lify-icon-'))
  try {
    const iconset = join(temporary, 'Lify.iconset')
    await mkdir(iconset)
    await Promise.all([16, 32, 128, 256, 512].flatMap(size => [1, 2].map(async (scale) => {
      const suffix = scale === 2 ? '@2x' : ''
      const pixels = size * scale
      await sharp(Buffer.from(document), { density: 72 * pixels / edge }).resize(pixels, pixels)
        .png().toFile(join(iconset, `icon_${size}x${size}${suffix}.png`))
    })))
    const output = new URL('resources/icon-macos.icns', desktop)
    execFileSync('/usr/bin/iconutil', ['--convert', 'icns', '--output', fileURLToPath(output), iconset])
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const source = await readFile(new URL('resources/icon.svg', desktop), 'utf8')
  const definitions = source.match(/<defs>[\s\S]*?<\/defs>/u)?.[0]
  const lightMark = source.match(/<g id="app-glyph">([\s\S]*?)<\/g>/u)?.[1]?.trim()
  if (definitions === undefined || lightMark === undefined || !lightMark.includes(gradient)) {
    throw new Error('brand assets: resources/icon.svg must contain the gradient and app-glyph group')
  }
  const darkMark = lightMark.replace(gradient, lightTile).replace('#00bfc1', accent)
  const sidebarLightMark = lightMark.replace(gradient, lightInk).replace('#00bfc1', '#008287')
  const macOutline = '<rect x="1" y="1" width="822" height="822" rx="184" fill="none" stroke="#d7e1e7" stroke-width="2"/>'
  const mac = svg(edge, edge, tile(sidebarLightMark, 100, 185, lightTile, macOutline))
  const windows = svg(edge, edge, tile(`<g id="tray-glyph">${darkMark}</g>`, 32, 180, darkTile))

  const badge = (dark: boolean): string => {
    const mark = dark ? darkMark : lightMark
    const border = dark ? '' : '<rect x="0.5" y="0.5" width="39" height="39" rx="9" fill="none" stroke="#d7e1e7"/>'
    return square(40, 9, dark ? darkTile : lightTile) + border + insetMark(mark, 0, 0, 40)
  }
  const name = (dark: boolean): string => `<g fill="${dark ? darkInk : lightInk}">${wordmark}</g>`
  const lockup = (dark: boolean): string => `${badge(dark)}<g transform="translate(50 4)">${name(dark)}</g>`
  const welcome = svg(112, 40, definitions + adaptiveArtwork(lockup(false), lockup(true)))
  const sidebarDarkMark = darkMark.replace(lightTile, darkInk)
  const sidebarMark = svg(40, 40, adaptiveArtwork(sidebarLightMark, sidebarDarkMark), markViewBox)

  const installer = (dark: boolean): string => svg(600, 196, definitions
    + `<g transform="translate(166 50) scale(2.4)">${lockup(dark)}</g>`)
  const sidebar = svg(164, 314, `<rect width="164" height="314" fill="${darkTile}"/>`
    + insetMark(darkMark, 14, 87, 136))
  const tray = packIco(await renderTrayIconEntries(Buffer.from(windows)))

  await Promise.all([
    renderDevelopmentIcon(mac),
    writeFile(new URL('resources/icon-macos.svg', desktop), mac),
    writeFile(new URL('resources/icon-windows.svg', desktop), windows),
    writePng(new URL('resources/icon.png', desktop), source),
    writePng(new URL('resources/icon-macos.png', desktop), mac),
    writePng(new URL('resources/icon-windows.png', desktop), windows),
    writeFile(TRAY_ICON_PATHS.output, tray),
    writeFile(new URL('renderer/assets/welcome-mark.svg', desktop), sidebarMark),
    writeFile(new URL('renderer/assets/welcome-brand.svg', desktop), welcome),
    writeFile(new URL('lify-brand-mark.svg', clientBrand), sidebarMark),
    writeFile(new URL('lify-brand-name.svg', clientBrand), svg(62, 35, adaptiveArtwork(name(false), name(true)))),
    writeFile(new URL('lify-brand-lockup.svg', clientBrand), welcome),
    writePng(new URL('installer/assets/brand.png', desktop), installer(false)),
    writePng(new URL('installer/assets/brand-2x.png', desktop), installer(false), 2),
    writePng(new URL('installer/assets/brand-dark.png', desktop), installer(true)),
    writePng(new URL('installer/assets/brand-dark-2x.png', desktop), installer(true), 2),
    writePng(new URL('installer/assets/uninstaller-sidebar.png', desktop), sidebar),
    writeFile(new URL('favicon.svg', webPublic), svg(64, 64, definitions + lightMark, markViewBox)),
    writeFile(new URL('favicon-dark.svg', webPublic), svg(64, 64, darkMark, markViewBox)),
  ])
  console.info(`brand assets: rendered desktop assets and favicons from ${fileURLToPath(new URL('resources/icon.svg', desktop))}`)
}

await main()
