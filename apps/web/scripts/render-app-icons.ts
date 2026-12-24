/**
 * Render the Web application's install icons from the Lify application tile.
 *
 * This script rasterizes the application tile
 * (`apps/desktop/resources/icon.svg`) into the committed PNGs under `public/`.
 * The generic 192px and 512px icons have
 * transparent rounded corners matching the macOS tile. Safari prefers the
 * linked Apple touch icon, which stays square for system masking. The maskable
 * variant scales the mark inside the platform's safe zone and keeps the
 * tile background opaque to the edges.
 *
 * The committed PNGs are the output; rerun
 * `pnpm --filter @deepseek-ai/dsh-web-frontend run render:app-icons` after the
 * tile artwork changes.
 * @module render-app-icons
 */

import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** Square vector tile owned by the desktop application. */
export const TILE_SOURCE = fileURLToPath(new URL('../../desktop/resources/icon.svg', import.meta.url))

/** Directory the generated PNGs are committed to. */
export const ICON_OUTPUT_DIRECTORY = fileURLToPath(new URL('../public/', import.meta.url))

/** Tile edge in source units; every render density is expressed against it. */
const TILE_EDGE = 1024

/** Corner radius in source units, scaled from the macOS tile. */
const TILE_CORNER_RADIUS = 230

/** Tile centre in source units, the fixed point of the maskable scale. */
const TILE_CENTER = TILE_EDGE / 2

/** Density at which the source's own 1:1 scale renders. */
const SOURCE_DENSITY = 72

/** Samples per output pixel along each axis before reduction. */
const RENDER_SCALE = 4

/**
 * Fraction of the original mark retained in a maskable icon. The shipped
 * icon checks measure the artwork against the platform's guaranteed circle.
 */
export const MASKABLE_ARTWORK_SCALE = 0.82

/** Radius a platform mask is guaranteed to show, as a fraction of the icon edge. */
export const MASKABLE_SAFE_RADIUS_RATIO = 0.4

/** Root element of the square SVG source. */
const SOURCE_ROOT = /^<svg[^>]*>/u

/** Group that contains both the background and the mark. */
const TILE_GROUP = '<g id="app-tile">'

/** Group inside the tile that contains the mark. */
const TILE_ARTWORK_GROUP = '<g id="app-glyph">'

/** One committed install icon: the manifest or link member it serves and its edge in pixels. */
export interface AppIconVariant {
  /** File name inside `public/`. */
  readonly file: string
  /** Square edge in pixels. */
  readonly size: number
  /** Target rendering; `tile` is an opaque square for system masking. */
  readonly kind: 'rounded' | 'tile' | 'maskable'
}

/**
 * Install icons the Web application ships. Chrome requires the 192px and 512px
 * raster pair to offer installation. Platforms that apply their own masks
 * receive a separate opaque maskable icon; Safari prefers the linked Apple touch icon.
 */
export const APP_ICON_VARIANTS: readonly AppIconVariant[] = [
  { file: 'icon-192.png', size: 192, kind: 'rounded' },
  { file: 'icon-512.png', size: 512, kind: 'rounded' },
  { file: 'icon-maskable-512.png', size: 512, kind: 'maskable' },
  { file: 'apple-touch-icon.png', size: 180, kind: 'tile' },
]

/** A scale about the tile centre, so a masked crop stays symmetric. */
function aboutCenter(scale: number): string {
  return `translate(${String(TILE_CENTER)} ${String(TILE_CENTER)}) scale(${String(scale)})`
    + ` translate(${String(-TILE_CENTER)} ${String(-TILE_CENTER)})`
}

/**
 * Use the full square tile for launchers that apply their own mask.
 * @param source - complete `icon.svg` document.
 * @returns the source tile after checking the groups used by the other variants.
 */
export function tileDocument(source: string): string {
  const trimmed = source.trim()
  if (!SOURCE_ROOT.test(trimmed)) throw new Error('app icons: the tile source has no root element')
  if (!trimmed.includes(TILE_GROUP)) throw new Error('app icons: the tile source has no tile group')
  if (!trimmed.includes(TILE_ARTWORK_GROUP)) throw new Error('app icons: the tile source has no artwork group')
  return trimmed
}

/**
 * Round the generic install tile for launchers that display it without a mask.
 * @param source - complete `icon.svg` document.
 * @returns an SVG document with transparent rounded corners and unscaled artwork.
 */
export function roundedDocument(source: string): string {
  const clip = '<clipPath id="install-tile-clip"><rect'
    + ` width="${String(TILE_EDGE)}" height="${String(TILE_EDGE)}"`
    + ` rx="${String(TILE_CORNER_RADIUS)}"/></clipPath>`
  return tileDocument(source).replace(TILE_GROUP, `${clip}<g id="app-tile" clip-path="url(#install-tile-clip)">`)
}

/**
 * Rewrite the tile source into a maskable icon with a full opaque background.
 * @param source - complete `icon.svg` document.
 * @returns an SVG document whose artwork survives a circular mask whole.
 */
export function maskableDocument(source: string): string {
  return tileDocument(source).replace(
    TILE_ARTWORK_GROUP,
    `${TILE_ARTWORK_GROUP.slice(0, -1)} transform="${aboutCenter(MASKABLE_ARTWORK_SCALE)}">`,
  )
}

/**
 * Rasterize one rewritten document at a square edge.
 * @param document - output of {@link tileDocument}, {@link roundedDocument} or {@link maskableDocument}.
 * @param size - square edge in pixels.
 * @returns the PNG bytes.
 */
async function renderPng(document: string, size: number): Promise<Buffer> {
  const { default: sharp } = await import('sharp')
  const renderSize = Math.max(TILE_EDGE, size * RENDER_SCALE)
  // A separate raster preserves the source's filters at full resolution and
  // prevents SVG resize optimizations from bypassing the downsampling step.
  const raster = await sharp(Buffer.from(document), { density: SOURCE_DENSITY * renderSize / TILE_EDGE })
    .png()
    .toBuffer()
  return sharp(raster)
    .resize(size, size, { kernel: 'lanczos3' })
    .png()
    .toBuffer()
}

function documentForVariant(source: string, kind: AppIconVariant['kind']): string {
  switch (kind) {
    case 'rounded': return roundedDocument(source)
    case 'tile': return tileDocument(source)
    case 'maskable': return maskableDocument(source)
    default: return assertNever(kind)
  }
}

/**
 * Render every install icon from the tile source.
 * @param source - complete `icon.svg` document.
 * @returns one PNG per {@link APP_ICON_VARIANTS} entry, in declaration order.
 */
export async function renderAppIcons(source: string): Promise<readonly { variant: AppIconVariant; png: Buffer }[]> {
  return Promise.all(APP_ICON_VARIANTS.map(async variant => ({
    variant,
    png: await renderPng(
      documentForVariant(source, variant.kind),
      variant.size,
    ),
  })))
}

async function main(): Promise<void> {
  const icons = await renderAppIcons(await readFile(TILE_SOURCE, 'utf8'))
  await Promise.all(icons.map(async ({ variant, png }) => {
    await writeFile(resolve(ICON_OUTPUT_DIRECTORY, variant.file), png)
  }))
  console.info(`app icons: wrote ${icons.map(icon => icon.variant.file).join(', ')} to ${ICON_OUTPUT_DIRECTORY}`)
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) await main()
