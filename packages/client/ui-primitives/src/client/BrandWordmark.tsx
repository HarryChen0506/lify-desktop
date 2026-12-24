import type { IconProps } from './icons/props.ts'
import lockupUrl from './assets/lify-brand-lockup.svg'
import markUrl from './assets/lify-brand-mark.svg'
import nameUrl from './assets/lify-brand-name.svg'

/** Display options for the Lify brand artwork. */
export interface BrandWordmarkProps extends IconProps {
  /** Show both parts (default), the name alone (false), or the mark alone. */
  includeMark?: boolean | 'mark-only' | undefined
}

const art = {
  lockup: { url: lockupUrl, aspect: 112 / 40 },
  mark: { url: markUrl, aspect: 1 },
  name: { url: nameUrl, aspect: 62 / 35 },
} as const

/**
 * Render Lify brand artwork in the containing document's color scheme.
 * @param props.size - artwork height in CSS pixels, defaulting to 24.
 * @param props.className - optional layout class.
 * @param props.includeMark - which part of the artwork to render.
 * @returns decorative artwork sized at its native aspect ratio.
 */
export function BrandWordmark({ size = 24, className, includeMark = true }: BrandWordmarkProps) {
  const wordmark = includeMark ? art.lockup : art.name
  const artwork = includeMark === 'mark-only' ? art.mark : wordmark
  return <img width={Math.round(size * artwork.aspect)} height={size} className={className} src={artwork.url} alt="" aria-hidden="true" draggable={false} />
}
