/**
 * Pure configuration and media helpers for dsh-music-panel.
 *
 * No Node or Cordis imports: the browser half and the tests reuse this module,
 * so everything here is a pure function over plain values.
 *
 * @module dsh-music-panel/config
 */

/** The shape every reader sees once a config has been normalized. */
export const DEFAULTS = Object.freeze({
  roots: [],
  depth: 4,
  extensions: ['mp3', 'flac', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'aac', 'mp4'],
  onlineQuality: 'standard',
  // 面板上要展示的在线来源（顺序即标签顺序）；本地库始终单独一栏。
  onlineSources: ['netease', 'qq', 'kugou'],
})

/** 支持的在线来源与音质档位（未知值一律丢弃，避免坏配置把面板打空）。 */
export const ONLINE_SOURCES = Object.freeze(['netease', 'qq', 'kugou'])
const QUALITIES = new Set(['standard', 'high', 'lossless'])

/** Extensions the scanner may emit; anything else is ignored on disk. */
export const SUPPORTED_EXTENSIONS = Object.freeze([
  'mp3', 'flac', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'aac', 'mp4', 'm4b',
])

/** Content type per extension; the stream route is the only consumer. */
export const MIME = Object.freeze({
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  m4b: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  aac: 'audio/aac',
})

/** Upper bounds that keep a malformed patch from making the scanner explode. */
const MAX_ROOTS = 32
const MAX_DEPTH = 8
const MAX_EXTENSIONS = 24
const MAX_ROOT_LENGTH = 4096

function strOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function clampInt(value, fallback, min, max) {
  const n = typeof value === 'number' ? value : Number.parseInt(value, 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.trunc(n), min), max)
}

/**
 * Normalize the raw patch/local config into the shape the rest of the plugin
 * reads. Unknown keys are dropped, arrays are bounded, and a missing or empty
 * extension list means "everything supported".
 *
 * @param {unknown} raw
 * @returns {{ roots: string[], depth: number, extensions: string[] }}
 */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const roots = Array.isArray(input.roots)
    ? input.roots
        .map(strOf)
        .filter((root) => root !== '' && root.length <= MAX_ROOT_LENGTH)
        .slice(0, MAX_ROOTS)
    : []

  const depth = clampInt(input.depth, DEFAULTS.depth, 0, MAX_DEPTH)

  const listed = Array.isArray(input.extensions)
    ? input.extensions
        .map((value) => strOf(value).toLowerCase().replace(/^\./, ''))
        .filter((value) => SUPPORTED_EXTENSIONS.includes(value))
    : []
  const extensions = listed.length > 0
    ? Array.from(new Set(listed)).slice(0, MAX_EXTENSIONS)
    : [...DEFAULTS.extensions]

  // 音质：设置页有选择器，就按选择器来（此前这里写死 standard，选「无损」等于没选）。
  const rawQuality = strOf(input.onlineQuality).toLowerCase()
  const onlineQuality = QUALITIES.has(rawQuality) ? rawQuality : DEFAULTS.onlineQuality

  // 展示哪些在线来源：留空表示只要本地库。
  const listedSources = Array.isArray(input.onlineSources)
    ? input.onlineSources
        .map((value) => strOf(value).toLowerCase())
        .filter((value) => ONLINE_SOURCES.includes(value))
    : []
  const onlineSources = input.onlineSources === undefined
    ? [...DEFAULTS.onlineSources]
    : Array.from(new Set(listedSources))

  return { roots, depth, extensions, onlineQuality, onlineSources }
}

/**
 * Lowercased extension without the dot, or '' when the name has none.
 *
 * @param {string} name
 */
export function extensionOf(name) {
  const base = String(name ?? '')
  const dot = base.lastIndexOf('.')
  if (dot < 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

/**
 * Content type for a stream response; falls back to octet-stream so an odd
 * extension can never make the browser guess wrong.
 *
 * @param {string} name
 */
export function mimeOf(name) {
  return MIME[extensionOf(name)] ?? 'application/octet-stream'
}

/**
 * Whether a file name may be scanned/streamed at all.
 *
 * @param {string} name
 * @param {readonly string[]} extensions
 */
export function isAllowedName(name, extensions) {
  return extensions.includes(extensionOf(name))
}
