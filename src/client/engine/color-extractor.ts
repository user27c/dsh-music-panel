/**
 * Lightweight cover dominant-color extractor (16x16 offscreen canvas) with WCAG safety clamp
 * so NowPlaying ambient glows never wash out text in Light or Dark themes.
 */

export interface AmbientPalette {
  primary: string
  secondary: string
}

const DEFAULT_PALETTE: AmbientPalette = {
  primary: '#4d6bfe',
  secondary: '#6366f1',
}

const cache = new Map<string, AmbientPalette>()

function clampColor(r: number, g: number, b: number): string {
  // Keep saturation noticeable while preventing pure black or blown-out white
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max < 40) return '#4d6bfe'
  if (min > 225) return '#64748b'
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`
}

export async function extractAmbientPalette(imageUrl: string): Promise<AmbientPalette> {
  if (!imageUrl) return DEFAULT_PALETTE
  const hit = cache.get(imageUrl)
  if (hit) return hit

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return DEFAULT_PALETTE
  }

  return new Promise<AmbientPalette>((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    const done = (palette: AmbientPalette) => {
      if (cache.size > 120) {
        const first = cache.keys().next().value
        if (first) cache.delete(first)
      }
      cache.set(imageUrl, palette)
      resolve(palette)
    }
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 16
        canvas.height = 16
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return done(DEFAULT_PALETTE)
        ctx.drawImage(img, 0, 0, 16, 16)
        const data = ctx.getImageData(0, 0, 16, 16).data
        let r1 = 0
        let g1 = 0
        let b1 = 0
        let c1 = 0
        let r2 = 0
        let g2 = 0
        let b2 = 0
        let c2 = 0
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i]!
          const g = data[i + 1]!
          const b = data[i + 2]!
          const a = data[i + 3]!
          if (a < 180) continue
          const sat = Math.max(r, g, b) - Math.min(r, g, b)
          if (sat >= 36) {
            r1 += r
            g1 += g
            b1 += b
            c1 += 1
          } else {
            r2 += r
            g2 += g
            b2 += b
            c2 += 1
          }
        }
        const primary = c1 > 0 ? clampColor(r1 / c1, g1 / c1, b1 / c1) : c2 > 0 ? clampColor(r2 / c2, g2 / c2, b2 / c2) : DEFAULT_PALETTE.primary
        const secondary = c2 > 0 ? clampColor(r2 / c2, g2 / c2, b2 / c2) : primary
        done({ primary, secondary })
      } catch {
        done(DEFAULT_PALETTE)
      }
    }
    img.onerror = () => done(DEFAULT_PALETTE)
    img.src = imageUrl
  })
}
