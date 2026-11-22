/**
 * Typed HTTP client for all `/music/*` endpoints on DSH Host.
 */

import type {
  CacheSongItem,
  CacheStats,
  ControlAck,
  EditableTags,
  LikeLevel,
  LyricsPayload,
  MusicConfig,
  OnlineMatchCandidate,
  OnlinePlaylistSummary,
  OnlineProvider,
  PlaybackPersistedState,
  PlayerRuntimeSnapshot,
  ProviderSummary,
  StatsRange,
  StatsResponse,
  TopListSummary,
  TrackKey,
  TrackMetaSnapshot,
  TrashItem,
  UnifiedTrack,
  UserPlaylist,
} from '../../shared/types.ts'

export const API_BASE = 'music/'

export class MusicApiError extends Error {
  readonly status: number
  readonly code: string
  readonly retryable?: boolean
  readonly action?: string

  constructor(status: number, code: string, message: string, retryable?: boolean, action?: string) {
    super(message)
    this.status = status
    this.code = code
    this.retryable = retryable
    this.action = action
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API_BASE + path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    throw new MusicApiError(res.status, 'BAD_RESPONSE', `HTTP ${res.status}`)
  }
  if (!res.ok || parsed.ok === false) {
    const err = (parsed.error && typeof parsed.error === 'object' ? parsed.error : {}) as Record<string, unknown>
    throw new MusicApiError(
      res.status,
      String(err.code || 'ERROR'),
      String(err.message || `HTTP ${res.status}`),
      Boolean(err.retryable),
      typeof err.action === 'string' ? err.action : undefined,
    )
  }
  return parsed as T
}

export function localStreamUrl(absPath: string): string {
  return `${API_BASE}stream?path=${encodeURIComponent(absPath)}`
}

export function localCoverUrl(absPath: string, bust?: number): string {
  return `${API_BASE}cover?path=${encodeURIComponent(absPath)}${bust ? `&v=${bust}` : ''}`
}

export function onlineStreamUrl(track: UnifiedTrack, quality?: string): string {
  const provider = track.source === 'local' ? 'kugou' : track.source
  const id = track.providerId || ''
  const qs = new URLSearchParams({ provider, id })
  if (quality) qs.set('quality', quality)
  if (track.title) qs.set('title', track.title)
  if (track.artist) qs.set('artist', track.artist)
  if (track.album) qs.set('album', track.album)
  if (track.coverUrl) qs.set('coverUrl', track.coverUrl)
  if (track.durationSec) qs.set('durationSec', String(Math.round(track.durationSec)))
  return `${API_BASE}online/stream?${qs.toString()}`
}

export function onlineCoverProxyUrl(url: string): string {
  return `${API_BASE}online/cover?url=${encodeURIComponent(url)}`
}

export function streamUrlForTrack(track: UnifiedTrack, quality?: string): string {
  if (track.source === 'local') return localStreamUrl(track.absPath || track.path)
  return onlineStreamUrl(track, quality)
}

export const musicApi = {
  // ── Config & Browse ──────────────────────────────────────────────────
  getConfig: () => requestJson<{ ok: true; config: MusicConfig }>('config'),
  saveConfig: (patch: Partial<MusicConfig>) =>
    requestJson<{ ok: true; config: MusicConfig }>('config', { method: 'POST', body: JSON.stringify(patch) }),
  browse: (dir?: string) =>
    requestJson<{
      ok: true
      dir: string
      parent: string | null
      home: string
      entries: Array<{ name: string; path: string }>
    }>(`browse${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`),

  // ── Local Library ────────────────────────────────────────────────────
  getLibrary: (refresh = false) =>
    requestJson<{
      ok: true
      tracks: UnifiedTrack[]
      roots: string[]
      truncated: boolean
      scannedAt: number
    }>(`library${refresh ? '?refresh=1' : ''}`),
  getTags: (absPath: string) =>
    requestJson<{
      ok: true
      tags: EditableTags
      format: { codec: string; bitrate: number; sampleRate: number; durationSec: number }
      hasCover: boolean
      canWrite: boolean
    }>(`tags?path=${encodeURIComponent(absPath)}`),
  saveTags: (absPath: string, tags: Partial<EditableTags> & { coverUrl?: string; coverBase64?: string }) =>
    requestJson<{ ok: true; track: UnifiedTrack | null }>(`tags?path=${encodeURIComponent(absPath)}`, {
      method: 'PUT',
      body: JSON.stringify(tags),
    }),
  onlineTagMatch: (payload: {
    title?: string
    artist?: string
    album?: string
    durationSec?: number
    query?: string
  }) =>
    requestJson<{ ok: true; candidates: OnlineMatchCandidate[] }>('online-search', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  removeLocalTracks: (paths: string[]) =>
    requestJson<{ ok: true; removed: string[]; errors: Array<{ path: string; message: string }> }>('remove', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  listTrash: () => requestJson<{ ok: true; items: TrashItem[] }>('trash'),
  restoreTrash: (name: string) =>
    requestJson<{ ok: true; restoredPath: string }>('trash/restore', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  emptyTrash: () => requestJson<{ ok: true; removed: number }>('trash/empty', { method: 'POST', body: '{}' }),
  revealLocal: (absPath: string) =>
    requestJson<{ ok: true }>('reveal', { method: 'POST', body: JSON.stringify({ path: absPath }) }),

  // ── Lyrics ───────────────────────────────────────────────────────────
  getLocalLyrics: (absPath: string, order?: string) =>
    requestJson<{ ok: true } & LyricsPayload>(
      `lyrics?path=${encodeURIComponent(absPath)}${order ? `&order=${encodeURIComponent(order)}` : ''}`,
    ),
  getOnlineLyrics: (provider: OnlineProvider, id: string, title?: string, artist?: string) => {
    const qs = new URLSearchParams({ provider, id })
    if (title) qs.set('title', title)
    if (artist) qs.set('artist', artist)
    return requestJson<{ ok: true } & LyricsPayload>(`online/lyric?${qs.toString()}`)
  },
  calibrateLyrics: (keyOrPath: string, offsetMs: number, write = false) =>
    requestJson<{ ok: true; offsetMs: number }>('lyrics/calibrate', {
      method: 'POST',
      body: JSON.stringify({ key: keyOrPath, path: keyOrPath, offsetMs, write }),
    }),
  searchOnlineLyrics: (query: string, title?: string, artist?: string) => {
    const qs = new URLSearchParams({ q: query })
    if (title) qs.set('title', title)
    if (artist) qs.set('artist', artist)
    return requestJson<{
      ok: true
      candidates: Array<{
        source: string
        id: string
        title: string
        artist: string
        album?: string
        durationSec?: number
        accesskey?: string
      }>
    }>(`lyrics/search?${qs.toString()}`)
  },
  fetchOnlineLyric: (source: string, id: string, accesskey?: string) => {
    const qs = new URLSearchParams({ source, id })
    if (accesskey) qs.set('accesskey', accesskey)
    return requestJson<{ ok: true; lrc: string }>(`lyrics/fetch?${qs.toString()}`)
  },
  saveLocalLyric: (absPath: string, lrc: string) =>
    requestJson<{ ok: true }>('lyrics/save', { method: 'POST', body: JSON.stringify({ path: absPath, lrc }) }),

  // ── Online Providers, Discover, Charts, Login & Cache ────────────────
  getProviders: () =>
    requestJson<{
      ok: true
      providers: Record<OnlineProvider, ProviderSummary>
      enabled: OnlineProvider[]
      quality: string
      smartFallback: boolean
      cache: CacheStats
    }>('online/providers'),
  searchOnline: (q: string, source: OnlineProvider | 'all' = 'all', limit = 30) =>
    requestJson<{ ok: true; tracks: UnifiedTrack[]; errors: Record<string, string> }>(
      `online/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(source)}&limit=${limit}`,
    ),
  discover: (provider: OnlineProvider, kind: 'daily' | 'history' = 'daily', refresh = false) =>
    requestJson<{ ok: true; tracks: UnifiedTrack[]; cached?: boolean; cachedAt?: number }>(
      `online/discover?provider=${encodeURIComponent(provider)}&kind=${encodeURIComponent(kind)}${refresh ? '&refresh=1' : ''}`,
    ),
  getTopLists: (provider: OnlineProvider, refresh = false) =>
    requestJson<{ ok: true; lists: TopListSummary[]; cached?: boolean }>(
      `online/toplists?provider=${encodeURIComponent(provider)}${refresh ? '&refresh=1' : ''}`,
    ),
  getTopListSongs: (provider: OnlineProvider, id: string, limit = 50, refresh = false) =>
    requestJson<{ ok: true; tracks: UnifiedTrack[]; cached?: boolean }>(
      `online/toplist-songs?provider=${encodeURIComponent(provider)}&id=${encodeURIComponent(id)}&limit=${limit}${refresh ? '&refresh=1' : ''}`,
    ),
  getRecommendedPlaylists: (provider: OnlineProvider, refresh = false) =>
    requestJson<{ ok: true; playlists: OnlinePlaylistSummary[]; cached?: boolean }>(
      `online/recommended-playlists?provider=${encodeURIComponent(provider)}${refresh ? '&refresh=1' : ''}`,
    ),
  getMyCloudPlaylists: (provider: OnlineProvider, refresh = false) =>
    requestJson<{ ok: true; playlists: OnlinePlaylistSummary[]; cached?: boolean }>(
      `online/my-playlists?provider=${encodeURIComponent(provider)}${refresh ? '&refresh=1' : ''}`,
    ),
  getCloudPlaylistSongs: (provider: OnlineProvider, id: string, kind?: string, refresh = false) => {
    const qs = new URLSearchParams({ provider, id })
    if (kind) qs.set('kind', kind)
    if (refresh) qs.set('refresh', '1')
    return requestJson<{ ok: true; tracks: UnifiedTrack[]; cached?: boolean; cachedAt?: number }>(
      `online/playlist-songs?${qs.toString()}`,
    )
  },
  addToCloudPlaylist: (provider: OnlineProvider, playlistId: string, track: UnifiedTrack) =>
    requestJson<{ ok: true }>('online/playlist-add', {
      method: 'POST',
      body: JSON.stringify({ provider, playlistId, id: track.providerId, title: track.title, artist: track.artist }),
    }),
  primeOnline: (provider: OnlineProvider, id: string, meta?: Partial<TrackMetaSnapshot>) =>
    requestJson<{ ok: true; cached: boolean; size?: number }>('online/prime', {
      method: 'POST',
      body: JSON.stringify({ provider, id, ...(meta ?? {}) }),
    }),
  loginStart: (provider: OnlineProvider, method: 'qr' | 'wx' = 'qr') =>
    requestJson<{ ok: true; token: string; qrSvg?: string; qrDataUrl?: string; url?: string }>('online/login/start', {
      method: 'POST',
      body: JSON.stringify({ provider, method }),
    }),
  loginStatus: (provider: OnlineProvider, token: string, method: 'qr' | 'wx' = 'qr') =>
    requestJson<{ ok: true; status: 'waiting' | 'scanned' | 'confirmed' | 'expired'; nickname?: string }>(
      `online/login/status?provider=${encodeURIComponent(provider)}&token=${encodeURIComponent(token)}&method=${encodeURIComponent(method)}`,
    ),
  logout: (provider: OnlineProvider) =>
    requestJson<{ ok: true }>('online/logout', { method: 'POST', body: JSON.stringify({ provider }) }),
  getCacheStats: () => requestJson<{ ok: true; cache: CacheStats }>('online/cache'),
  listCacheSongs: () => requestJson<{ ok: true; items: CacheSongItem[]; cache: CacheStats }>('online/cache/list'),
  removeCacheSong: (provider: OnlineProvider, id: string) =>
    requestJson<{ ok: true; cache: CacheStats }>('online/cache/remove', {
      method: 'POST',
      body: JSON.stringify({ provider, id }),
    }),
  clearCache: () =>
    requestJson<{ ok: true; cache: CacheStats }>('online/cache', {
      method: 'POST',
      body: JSON.stringify({ action: 'clear' }),
    }),

  // ── Unified User State: Likes, History, Playlists, Stats, Playback ───
  getLikes: (opts?: { source?: string; level?: number }) => {
    const qs = new URLSearchParams()
    if (opts?.source) qs.set('source', opts.source)
    if (opts?.level) qs.set('level', String(opts.level))
    return requestJson<{ ok: true; tracks: UnifiedTrack[]; levels: Record<TrackKey, LikeLevel> }>(
      `likes${qs.toString() ? `?${qs.toString()}` : ''}`,
    )
  },
  setLike: (key: TrackKey, level: LikeLevel, meta?: Partial<TrackMetaSnapshot>) =>
    requestJson<{ ok: true; key: TrackKey; level: LikeLevel }>('likes', {
      method: 'POST',
      body: JSON.stringify({ key, level, meta }),
    }),
  getHistory: (source = 'all', limit = 150) =>
    requestJson<{ ok: true; tracks: UnifiedTrack[] }>(`history?source=${encodeURIComponent(source)}&limit=${limit}`),
  recordHistory: (key: TrackKey, meta?: Partial<TrackMetaSnapshot>) =>
    requestJson<{ ok: true }>('history', { method: 'POST', body: JSON.stringify({ key, meta }) }),
  clearHistory: (opts?: { key?: TrackKey; source?: string }) => {
    const qs = new URLSearchParams()
    if (opts?.key) qs.set('key', opts.key)
    if (opts?.source) qs.set('source', opts.source)
    return requestJson<{ ok: true; removed: number }>(`history${qs.toString() ? `?${qs.toString()}` : ''}`, {
      method: 'DELETE',
    })
  },
  listPlaylists: () => requestJson<{ ok: true; playlists: UserPlaylist[] }>('playlists'),
  getPlaylist: (id: string) => requestJson<{ ok: true; playlist: UserPlaylist }>(`playlists/${encodeURIComponent(id)}`),
  createPlaylist: (name: string, items?: Array<{ key: TrackKey; meta?: Partial<TrackMetaSnapshot> }>, description?: string) =>
    requestJson<{ ok: true; playlist: UserPlaylist }>('playlists', {
      method: 'POST',
      body: JSON.stringify({ name, description, items }),
    }),
  updatePlaylist: (
    id: string,
    patch: {
      name?: string
      description?: string
      add?: Array<{ key: TrackKey; meta?: Partial<TrackMetaSnapshot> }>
      remove?: TrackKey[]
      reorder?: TrackKey[]
    },
  ) =>
    requestJson<{ ok: true; playlist: UserPlaylist }>(`playlists/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deletePlaylist: (id: string) =>
    requestJson<{ ok: true }>(`playlists/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getStats: (range: StatsRange = 'all') => requestJson<StatsResponse>(`stats?range=${encodeURIComponent(range)}`),
  reportListen: (payload: { key: TrackKey; seconds: number; counted?: boolean; meta?: Partial<TrackMetaSnapshot> }) =>
    requestJson<{ ok: true; plays: number; playSeconds: number }>('listen', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getPlaybackState: () => requestJson<{ ok: true; state: PlaybackPersistedState | null }>('state'),
  savePlaybackState: (state: PlaybackPersistedState) =>
    requestJson<{ ok: true }>('state', { method: 'POST', body: JSON.stringify(state) }),
  sendControlAck: (ack: ControlAck) =>
    requestJson<{ ok: true }>('control/ack', { method: 'POST', body: JSON.stringify(ack) }),
  reportRuntimeSnapshot: (state: PlayerRuntimeSnapshot) =>
    requestJson<{ ok: true }>('control/state', { method: 'POST', body: JSON.stringify(state) }),
}
