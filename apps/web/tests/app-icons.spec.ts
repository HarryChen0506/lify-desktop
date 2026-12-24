/** Committed install icon dimensions and the generator's corner treatment and safe-zone scale. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  APP_ICON_VARIANTS, ICON_OUTPUT_DIRECTORY, MASKABLE_ARTWORK_SCALE, TILE_SOURCE,
  maskableDocument, roundedDocument, tileDocument,
} from '../scripts/render-app-icons.ts'
import { pngSize } from './png-size.ts'

describe('web install icons', () => {
  it('ships every declared variant at its declared edge', async () => {
    for (const variant of APP_ICON_VARIANTS) {
      expect(pngSize(await readFile(join(ICON_OUTPUT_DIRECTORY, variant.file))))
        .toEqual([variant.size, variant.size])
    }
  })

  it('preserves the full tile and scales only the maskable mark', async () => {
    const source = await readFile(TILE_SOURCE, 'utf8')
    const tile = tileDocument(source)
    const maskable = maskableDocument(source)
    expect(tile).toBe(source.trim())
    expect(maskable).toBe(tile.replace('<g id="app-glyph">',
      `<g id="app-glyph" transform="translate(512 512) scale(${MASKABLE_ARTWORK_SCALE}) translate(-512 -512)">`))
  })

  it('rounds the full tile with the macOS corner geometry and unscaled artwork', async () => {
    const source = await readFile(TILE_SOURCE, 'utf8')
    const rounded = roundedDocument(source)
    const macos = await readFile(new URL('../../desktop/resources/icon-macos.svg', import.meta.url), 'utf8')
    expect(rounded).toContain('viewBox="0 0 1024 1024"')
    expect(rounded).toContain('<g id="app-tile" clip-path="url(#install-tile-clip)">')
    expect(rounded).not.toContain(`scale(${MASKABLE_ARTWORK_SCALE})`)
    expect(rounded).toContain(source.match(/<path\b[^>]*>/u)![0])
    expect(rounded).toContain('<g id="app-glyph">')
    const corner = Number(rounded.match(/<clipPath\b[^>]*><rect\b[^>]*\brx="([^"]+)"/u)?.[1])
    const macTile = macos.match(/<rect width="(\d+)" height="\d+" rx="(\d+)"/u)
    expect(Number(macTile?.[2]) / Number(macTile?.[1])).toBeCloseTo(corner / 1024, 3)
  })

  it('clips the tile when another group precedes it', async () => {
    const source = await readFile(TILE_SOURCE, 'utf8')
    const precedingGroup = '<g><rect width="1" height="1"/></g>'
    const rounded = roundedDocument(source.replace(
      '<g id="app-tile">',
      `${precedingGroup}<g id="app-tile">`,
    ))
    expect(rounded).toContain(`${precedingGroup}<clipPath id="install-tile-clip">`)
  })

  it('preserves attributes on the source definitions', async () => {
    const source = await readFile(TILE_SOURCE, 'utf8')
    expect(roundedDocument(source.replace('<defs>', '<defs id="tile-definitions">')))
      .toContain('<defs id="tile-definitions">')
  })

  it('rejects non-PNG bytes and incomplete image headers', () => {
    expect(() => pngSize(Buffer.from('<svg/>'))).toThrow(/PNG IHDR/)
    expect(() => pngSize(Buffer.alloc(33))).toThrow(/PNG IHDR/)
  })

  it('fails loudly on a source without the tile it transforms', () => {
    expect(() => tileDocument('')).toThrow(/no root element/)
    expect(() => tileDocument('<svg></svg>')).toThrow(/no tile group/)
    expect(() => maskableDocument('<svg><g id="app-tile"></g></svg>'))
      .toThrow(/no artwork group/)
  })
})
