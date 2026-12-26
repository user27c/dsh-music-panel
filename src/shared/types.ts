/**
 * Shared domain types & wire contracts between DSH Host and Web Client.
 */

export type OnlineProvider = 'kugou' | 'netease' | 'qq'
export type TrackSource = 'local' | OnlineProvider
export type OnlineQuality = 'standard' | 'high' | 'lossless'
export type LikeLevel = 0 | 1 | 2 | 3
export type PlayLoop = 'all' | 'one' | 'none'
export type PlayOrder = 'list' | 'random'
export type StatsRange = 'week' | 'month' | 'year' | 'all'
export type StageMode = 'split' | 'lyrics' | 'ambient'

/**
 * Unified track key:
 * - Local:  `local:<absPath>` (canonicalized absolute path; keeps full compatibility with legacy path lookups)
 * - Online: `online:<provider>:<id>`
 */
export type TrackKey = string

export interface TrackQualityInfo {
  codec?: string
  bitrate?: number
  sampleRate?: number
  hint?: string
}

export interface UnifiedTrack {
  key: TrackKey
  /** Backward-compatible path identifier: absPath for local, `online:<provider>:<id>` for online. */
  path: string
  source: TrackSource
  providerId?: string
  absPath?: string
  folder?: string
  name?: string
  ext?: string
  size?: number
  mtime?: number
  title: string
  artist: string
  album: string
  year?: number
  durationSec: number
  coverUrl?: string
  hasCover: boolean
  quality?: TrackQualityInfo
  /** User-specific state merged on read. */
  likeLevel: LikeLevel
  plays: number
  playSeconds?: number
  lastPlayedAt?: number
  addedAt?: number
  fileId?: number
  orderIndex?: number
  cached?: boolean
  /** Local search keys (pinyin full / initials). */
  py?: string
  pyf?: string
}

export interface LyricWord {
  t: number
  end: number
  text: string
}

export interface LyricLine {
  t: number
  end?: number
  text: string
  words?: LyricWord[]
  translation?: string
  romanization?: string
}

export interface LyricsPayload {
  trackKey: TrackKey
  timed: boolean
  wordLevel: boolean
  source: 'embedded' | 'sidecar' | 'krc' | 'qrc' | 'yrc' | 'lrc' | null
  offsetMs: number
  lines: LyricLine[]
}

export interface MusicConfig {
  roots: string[]
  depth: number
  extensions: string[]
  onlineQuality: OnlineQuality
  onlineSources: OnlineProvider[]
  smartFallback: boolean
}

export interface ProviderSummary {
  loggedIn: boolean
  nickname: string
  vipLevel?: number
  capabilities: ProviderCapabilities
}

export interface ProviderCapabilities {
  search: boolean
  stream: boolean
  lyric: boolean
  wordLyric: boolean
  playlists: boolean
  playlistWrite: boolean
  dailyRecommend: boolean
  listenHistory: boolean
  topLists: boolean
  recommendedPlaylists: boolean
  qrLogin: boolean
  wxLogin?: boolean
}

export interface OnlinePlaylistSummary {
  provider: OnlineProvider
  id: string
  name: string
  cover: string
  trackCount: number
  creator: string
  kind: string
  creatorGid?: string
  isDefault: boolean
  isLike: boolean
}

export interface TopListSummary {
  provider: OnlineProvider
  id: string
  name: string
  cover: string
  updateFreq?: string
  description?: string
}

export interface UserPlaylist {
  id: string
  name: string
  description?: string
  coverUrl?: string
  trackKeys: TrackKey[]
  tracks?: UnifiedTrack[]
  trackCount: number
  createdAt: number
  updatedAt: number
}

export interface PlaybackPersistedState {
  queue: TrackKey[]
  index: number
  positionSec: number
  durationSec: number
  loop: PlayLoop
  order: PlayOrder
  volume?: number
  muted?: boolean
  updatedAt: number
  meta: Record<TrackKey, TrackMetaSnapshot>
}

export interface TrackMetaSnapshot {
  key: TrackKey
  source: TrackSource
  providerId?: string
  absPath?: string
  title: string
  artist: string
  album: string
  coverUrl?: string
  hasCover?: boolean
  durationSec: number
  quality?: TrackQualityInfo
}

export interface StatsTrackRow {
  key: TrackKey
  source: TrackSource
  providerId?: string
  absPath?: string
  title: string
  artist: string
  album: string
  coverUrl?: string
  hasCover: boolean
  plays: number
  playSeconds: number
  lastPlayedAt: number
  missing?: boolean
}

export interface StatsDailyPoint {
  day: string
  plays: number
  seconds: number
}

export interface StatsArtistRow {
  artist: string
  plays: number
  playSeconds: number
  trackCount: number
  coverUrl?: string
  sampleKey?: TrackKey
}

export interface StatsResponse {
  ok: true
  range: StatsRange
  totals: {
    plays: number
    playSeconds: number
    trackCount: number
  }
  rows: StatsTrackRow[]
  daily: StatsDailyPoint[]
  topArtists: StatsArtistRow[]
}

export interface CacheStats {
  files: number
  bytes: number
  maxBytes: number
}

export interface CacheSongItem {
  key: TrackKey
  provider: OnlineProvider
  id: string
  title: string
  artist: string
  album: string
  coverUrl?: string
  size: number
  mtime: number
  hasLyric: boolean
  requestedQuality?: string
  actualQuality?: string
}

export interface TrashItem {
  name: string
  originalName: string
  size: number
  trashedAt: number
  originalPath?: string
}

export interface ControlCommand {
  cmdId: string
  action:
    | 'play'
    | 'play_tracks'
    | 'pause'
    | 'resume'
    | 'toggle'
    | 'next'
    | 'previous'
    | 'seek'
    | 'set_volume'
    | 'set_mode'
    | 'insert_next'
    | 'enqueue'
    | 'sleep_timer'
    | 'state_query'
  query?: string
  source?: TrackSource
  tracks?: UnifiedTrack[]
  startIndex?: number
  positionSec?: number
  volume?: number
  loop?: PlayLoop
  order?: PlayOrder
  minutes?: number
  at: number
}

export interface PlayerRuntimeSnapshot {
  playing: boolean
  loading: boolean
  currentTrack: TrackMetaSnapshot | null
  queueLength: number
  index: number
  currentTime: number
  duration: number
  volume: number
  muted: boolean
  loop: PlayLoop
  order: PlayOrder
  sleepTimerEndsAt: number | null
}

export interface ControlAck {
  cmdId: string
  ok: boolean
  message?: string
  state?: PlayerRuntimeSnapshot
}

export type SseEvent =
  | { type: 'connected'; clientId: string; at: number }
  | { type: 'control.command'; command: ControlCommand }
  | { type: 'cache.progress'; trackKey: TrackKey; provider: OnlineProvider; id: string; bytes: number; total: number }
  | { type: 'cache.ready'; trackKey: TrackKey; provider: OnlineProvider; id: string; size: number; quality?: string }
  | { type: 'library.updated'; reason: string; affectedKey?: TrackKey }
  | { type: 'stats.updated'; trackKey: TrackKey; plays: number; playSeconds: number }
  | { type: 'like.updated'; trackKey: TrackKey; level: LikeLevel }

export interface ApiError {
  code: string
  message: string
  retryable?: boolean
  action?: 'relogin' | 'retry' | 'open_settings'
}

export interface EditableTags {
  title: string
  artist: string
  album: string
  year: string
  track: string
  disc: string
  genre: string
  albumArtist: string
  composer: string
  lyricist: string
  comment: string
  lyrics: string
}

export interface OnlineMatchCandidate {
  source: string
  id: string
  title: string
  artist: string
  album: string
  year: string
  track: string
  disc: string
  genre: string
  coverUrl: string
  durationMs: number
}
