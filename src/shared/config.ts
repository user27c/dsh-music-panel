import type { MusicConfig, OnlineProvider, OnlineQuality } from './types.ts'

export const ONLINE_SOURCES: readonly OnlineProvider[] = Object.freeze(['kugou', 'netease', 'qq'])

export const SUPPORTED_EXTENSIONS: readonly string[] = Object.freeze([
  'mp3', 'flac', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'aac', 'mp4', 'm4b',
])

/** Personal-first default: KuGou enabled by default; NetEase & QQ toggled on-demand in Settings. */
export const DEFAULTS: Readonly<MusicConfig> = Object.freeze({
  roots: [],
  depth: 4,
  extensions: ['mp3', 'flac', 'm4a', 'wav', 'ogg', 'oga', 'opus', 'aac', 'mp4'],
  onlineQuality: 'standard',
  onlineSources: ['kugou'] as OnlineProvider[],
  smartFallback: false,
})

const QUALITIES = new Set<OnlineQuality>(['standard', 'high', 'lossless'])

export const MIME: Readonly<Record<string, string>> = Object.freeze({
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

const MAX_ROOTS = 32
const MAX_DEPTH = 8
const MAX_EXTENSIONS = 24
const MAX_ROOT_LENGTH = 4096

function strOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.trunc(n), min), max)
}

export function normalizeConfig(raw: unknown): MusicConfig {
  const input = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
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
  const extensions =
    listed.length > 0 ? Array.from(new Set(listed)).slice(0, MAX_EXTENSIONS) : [...DEFAULTS.extensions]

  const rawQuality = strOf(input.onlineQuality).toLowerCase() as OnlineQuality
  const onlineQuality: OnlineQuality = QUALITIES.has(rawQuality) ? rawQuality : DEFAULTS.onlineQuality

  const listedSources = Array.isArray(input.onlineSources)
    ? (input.onlineSources
        .map((value) => strOf(value).toLowerCase())
        .filter((value): value is OnlineProvider => (ONLINE_SOURCES as readonly string[]).includes(value)))
    : []
  const onlineSources: OnlineProvider[] =
    input.onlineSources === undefined ? [...DEFAULTS.onlineSources] : Array.from(new Set(listedSources))

  const smartFallback = input.smartFallback === true

  return { roots, depth, extensions, onlineQuality, onlineSources, smartFallback }
}

export function extensionOf(name: string): string {
  const base = String(name ?? '')
  const dot = base.lastIndexOf('.')
  if (dot < 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

export function mimeOf(name: string): string {
  return MIME[extensionOf(name)] ?? 'application/octet-stream'
}

export function isAllowedName(name: string, extensions: readonly string[]): boolean {
  return extensions.includes(extensionOf(name))
}
