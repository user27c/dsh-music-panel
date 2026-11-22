import type { OnlineProvider, TrackKey, TrackMetaSnapshot, TrackSource, UnifiedTrack } from './types.ts'

const ONLINE_SET = new Set<string>(['kugou', 'netease', 'qq'])

export function isOnlineProvider(value: unknown): value is OnlineProvider {
  return typeof value === 'string' && ONLINE_SET.has(value)
}

export function makeOnlineKey(provider: OnlineProvider, id: string): TrackKey {
  return `online:${provider}:${id}`
}

export function makeLocalKey(absPath: string): TrackKey {
  return absPath.startsWith('local:') ? absPath : `local:${absPath}`
}

export function legacyPathFromKey(key: TrackKey): string {
  if (key.startsWith('local:')) return key.slice(6)
  return key
}

export function keyFromLegacyPath(path: string): TrackKey {
  if (path.startsWith('online:') || path.startsWith('local:')) return path
  return `local:${path}`
}

export function parseTrackKey(key: string):
  | { source: 'local'; absPath: string; key: TrackKey }
  | { source: OnlineProvider; provider: OnlineProvider; id: string; key: TrackKey }
  | null {
  if (typeof key !== 'string' || key === '') return null
  if (key.startsWith('online:')) {
    const rest = key.slice(7)
    const idx = rest.indexOf(':')
    if (idx <= 0 || idx >= rest.length - 1) return null
    const provider = rest.slice(0, idx)
    const id = rest.slice(idx + 1)
    if (!isOnlineProvider(provider) || id === '') return null
    return { source: provider, provider, id, key }
  }
  const absPath = key.startsWith('local:') ? key.slice(6) : key
  if (absPath === '') return null
  return { source: 'local', absPath, key: makeLocalKey(absPath) }
}

export function toMetaSnapshot(track: UnifiedTrack): TrackMetaSnapshot {
  return {
    key: track.key,
    source: track.source,
    providerId: track.providerId,
    absPath: track.absPath,
    title: track.title,
    artist: track.artist,
    album: track.album,
    coverUrl: track.coverUrl,
    hasCover: track.hasCover,
    durationSec: track.durationSec,
    quality: track.quality,
  }
}

export function trackFromSnapshot(snap: TrackMetaSnapshot): UnifiedTrack {
  const parsed = parseTrackKey(snap.key)
  const source: TrackSource = parsed ? parsed.source : snap.source
  const path = legacyPathFromKey(snap.key)
  return {
    key: snap.key,
    path,
    source,
    providerId: snap.providerId ?? (parsed && parsed.source !== 'local' ? parsed.id : undefined),
    absPath: snap.absPath ?? (parsed && parsed.source === 'local' ? parsed.absPath : undefined),
    title: snap.title || path,
    artist: snap.artist || '',
    album: snap.album || '',
    durationSec: Number(snap.durationSec) || 0,
    coverUrl: snap.coverUrl || '',
    hasCover: snap.hasCover === true,
    quality: snap.quality,
    likeLevel: 0,
    plays: 0,
  }
}

/** Last.fm / MusicBee rule: count one play after half duration or 4 minutes, whichever comes first. */
export function playThresholdSeconds(durationSec: number): number {
  const d = Number(durationSec)
  if (!Number.isFinite(d) || d <= 0) return 240
  if (d <= 30) return d + 0.5
  return Math.min(d / 2, 240)
}

export function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const hours = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

export function formatBytes(bytes: number): string {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function localDayKey(ts = Date.now()): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}
