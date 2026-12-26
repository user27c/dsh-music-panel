/**
 * Unified Client Reactive Stores (`useSyncExternalStore`) for DSH Sonic Space v2:
 * - `prefsStore`: UI preferences + automatic one-time migration from legacy v0.11 `localStorage` keys
 * - `lyricStore`: Single shared lyric fetch & word/line sync engine (used by NowPlaying, HeaderPill & Composer)
 * - `libraryStore`: Config, providers, local tracks, unified 3-heart likes, hybrid playlists, cloud playlists, toasts
 * - `navStore`: Spatial route state, search query & history, NowPlaying stage, Queue drawer, modals, DSH layout bridge
 */

import { useSyncExternalStore } from 'react'
import type {
  CacheStats,
  LikeLevel,
  LyricLine,
  LyricsPayload,
  MusicConfig,
  OnlinePlaylistSummary,
  OnlineProvider,
  ProviderSummary,
  StageMode,
  TopListSummary,
  TrackKey,
  UnifiedTrack,
  UserPlaylist,
} from '../../shared/types.ts'
import { DEFAULTS } from '../../shared/config.ts'
import { toMetaSnapshot } from '../../shared/track.ts'
import { musicApi } from '../api/music-client.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { sseBridge } from '../engine/sse-bridge.ts'

// ── Generic Tiny External Store ──────────────────────────────────────────
type Listener = () => void

class ExternalStore<T> {
  protected state: T
  private listeners = new Set<Listener>()

  constructor(initial: T) {
    this.state = initial
  }

  getSnapshot = (): T => this.state

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  protected setState(patch: Partial<T> | ((prev: T) => T)): void {
    this.state = typeof patch === 'function' ? patch(this.state) : { ...this.state, ...patch }
    for (const fn of this.listeners) {
      try {
        fn()
      } catch {
        // isolate subscriber errors
      }
    }
  }
}

export function useStore<T>(store: ExternalStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}

// ── 1. PrefsStore ────────────────────────────────────────────────────────
export interface MusicPrefs {
  density: 'compact' | 'comfortable'
  viewMode: 'list' | 'grid'
  circularCover: boolean
  vinylRing: boolean
  coverSpin: boolean
  stageMode: StageMode
  lyricOrder: string[]
  lyricAlign: 'left' | 'center' | 'right'
  lyricSize: number
  lyricWeight: number
  lyricBlur: boolean
  showTranslation: boolean
  showRomanization: boolean
  translationScale: number
  wordHighlight: boolean
  headerLyrics: boolean
  composerLyrics: boolean
  composerLyricPlace: 'input-left' | 'above'
  composerQueueButton: boolean
  resumeOnStart: boolean
  autoResume: boolean
  onboardingDone: boolean
}

const PREFS_V2_KEY = 'dsh-music.prefs.v2'
const PREFS_LEGACY_KEY = 'dsh-music.prefs'

export const DEFAULT_PREFS: MusicPrefs = {
  density: 'compact',
  viewMode: 'list',
  circularCover: true,
  vinylRing: false,
  coverSpin: true,
  stageMode: 'split',
  lyricOrder: ['embedded', 'lrc'],
  lyricAlign: 'center',
  lyricSize: 20,
  lyricWeight: 600,
  lyricBlur: true,
  showTranslation: true,
  showRomanization: false,
  translationScale: 78,
  wordHighlight: true,
  headerLyrics: true,
  composerLyrics: false,
  composerLyricPlace: 'input-left',
  composerQueueButton: true,
  resumeOnStart: true,
  autoResume: false,
  onboardingDone: false,
}

function loadInitialPrefs(): MusicPrefs {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_PREFS }
  try {
    const v2 = localStorage.getItem(PREFS_V2_KEY)
    if (v2) {
      return { ...DEFAULT_PREFS, ...(JSON.parse(v2) as Partial<MusicPrefs>) }
    }
    const legacy = localStorage.getItem(PREFS_LEGACY_KEY)
    if (legacy) {
      const parsed = JSON.parse(legacy) as Partial<MusicPrefs>
      const merged = { ...DEFAULT_PREFS, ...parsed }
      localStorage.setItem(PREFS_V2_KEY, JSON.stringify(merged))
      return merged
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_PREFS }
}

class PrefsStore extends ExternalStore<MusicPrefs> {
  constructor() {
    super(loadInitialPrefs())
  }

  update(patch: Partial<MusicPrefs>): void {
    this.setState(patch)
    try {
      localStorage.setItem(PREFS_V2_KEY, JSON.stringify(this.state))
    } catch {
      // ignore
    }
  }
}

export const prefsStore = new PrefsStore()

// ── 2. Shared LyricStore (NowPlaying + HeaderPill + ComposerLyrics) ──────
export interface LyricStoreState {
  trackKey: TrackKey
  loading: boolean
  payload: LyricsPayload | null
  lines: LyricLine[]
  timed: boolean
  wordLevel: boolean
  offsetMs: number
  error: string
}

class LyricStore extends ExternalStore<LyricStoreState> {
  private cache = new Map<string, LyricsPayload>()
  private inflightKey = ''

  constructor() {
    super({
      trackKey: '',
      loading: false,
      payload: null,
      lines: [],
      timed: false,
      wordLevel: false,
      offsetMs: 0,
      error: '',
    })

    // Automatically follow currentTrack changes from audioEngine
    audioEngine.subscribeState(() => {
      const tr = audioEngine.getState().currentTrack
      const key = tr?.key ?? ''
      if (key !== this.state.trackKey) {
        void this.loadForTrack(tr)
      }
    })
  }

  async loadForTrack(track: UnifiedTrack | null, force = false): Promise<void> {
    if (!track) {
      this.inflightKey = ''
      this.setState({
        trackKey: '',
        loading: false,
        payload: null,
        lines: [],
        timed: false,
        wordLevel: false,
        offsetMs: 0,
        error: '',
      })
      return
    }

    const order = prefsStore.getSnapshot().lyricOrder.join(',')
    const cacheKey = `${track.key}|${order}`
    if (!force && this.cache.has(cacheKey)) {
      const hit = this.cache.get(cacheKey)!
      this.setState({
        trackKey: track.key,
        loading: false,
        payload: hit,
        lines: hit.lines,
        timed: hit.timed,
        wordLevel: hit.wordLevel,
        offsetMs: hit.offsetMs,
        error: '',
      })
      return
    }

    this.inflightKey = track.key
    this.setState({
      trackKey: track.key,
      loading: true,
      payload: null,
      lines: [],
      timed: false,
      wordLevel: false,
      offsetMs: 0,
      error: '',
    })

    try {
      const res =
        track.source === 'local'
          ? await musicApi.getLocalLyrics(track.absPath || track.path, order)
          : await musicApi.getOnlineLyrics(track.source, track.providerId || '', track.title, track.artist)

      if (this.inflightKey !== track.key) return
      const payload: LyricsPayload = {
        trackKey: res.trackKey || track.key,
        timed: Boolean(res.timed),
        wordLevel: Boolean(res.wordLevel),
        source: res.source ?? null,
        offsetMs: Number(res.offsetMs) || 0,
        lines: Array.isArray(res.lines) ? res.lines : [],
      }
      if (this.cache.size > 80) {
        const oldest = this.cache.keys().next().value
        if (oldest) this.cache.delete(oldest)
      }
      this.cache.set(cacheKey, payload)
      this.setState({
        trackKey: track.key,
        loading: false,
        payload,
        lines: payload.lines,
        timed: payload.timed,
        wordLevel: payload.wordLevel,
        offsetMs: payload.offsetMs,
        error: '',
      })
    } catch (err) {
      if (this.inflightKey !== track.key) return
      this.setState({
        loading: false,
        lines: [],
        timed: false,
        wordLevel: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  invalidate(trackKey?: TrackKey): void {
    if (!trackKey) {
      this.cache.clear()
      return
    }
    for (const k of this.cache.keys()) {
      if (k.startsWith(`${trackKey}|`)) this.cache.delete(k)
    }
  }

  async calibrate(deltaOrExactMs: number, isAbsolute = false, writeFile = false): Promise<void> {
    const tr = audioEngine.getState().currentTrack
    if (!tr) return
    const next = Math.max(
      -60_000,
      Math.min(60_000, isAbsolute ? deltaOrExactMs : this.state.offsetMs + deltaOrExactMs),
    )
    this.setState({ offsetMs: next })
    await musicApi.calibrateLyrics(tr.source === 'local' ? tr.absPath || tr.path : tr.key, next, writeFile)
    if (writeFile) {
      this.invalidate(tr.key)
      await this.loadForTrack(tr, true)
    }
  }

  /** Compute active line index given playback time in seconds. */
  activeLineIndex(currentSec: number): number {
    const { lines, timed, offsetMs } = this.state
    if (!timed || lines.length === 0) return -1
    const t = currentSec + offsetMs / 1000
    let lo = 0
    let hi = lines.length - 1
    let ans = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (lines[mid]!.t <= t + 0.05) {
        ans = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return ans
  }
}

export const lyricStore = new LyricStore()

// ── 3. LibraryStore (Config, Providers, Local, Likes, Playlists, Toasts) ─
export interface ToastItem {
  id: string
  message: string
  tone: 'info' | 'success' | 'error'
}

export interface LibraryState {
  initialized: boolean
  config: MusicConfig
  providers: Record<OnlineProvider, ProviderSummary>
  cache: CacheStats
  localTracks: UnifiedTrack[]
  localLoading: boolean
  localTruncated: boolean
  likeLevels: Record<TrackKey, LikeLevel>
  likedTracks: UnifiedTrack[]
  userPlaylists: UserPlaylist[]
  cloudPlaylists: Record<OnlineProvider, OnlinePlaylistSummary[]>
  toasts: ToastItem[]
  coverVersion: number
  authVersion: number
}

const EMPTY_PROVIDER: ProviderSummary = {
  loggedIn: false,
  nickname: '',
  capabilities: {
    search: true,
    stream: true,
    lyric: true,
    wordLyric: true,
    playlists: true,
    playlistWrite: true,
    dailyRecommend: true,
    listenHistory: true,
    topLists: true,
    recommendedPlaylists: true,
    qrLogin: true,
  },
}

class LibraryStore extends ExternalStore<LibraryState> {
  private sseBound = false

  constructor() {
    super({
      initialized: false,
      config: { ...DEFAULTS },
      providers: {
        kugou: { ...EMPTY_PROVIDER },
        netease: { ...EMPTY_PROVIDER },
        qq: { ...EMPTY_PROVIDER },
      },
      cache: { files: 0, bytes: 0, maxBytes: 10 * 1024 * 1024 * 1024 },
      localTracks: [],
      localLoading: false,
      localTruncated: false,
      likeLevels: {},
      likedTracks: [],
      userPlaylists: [],
      cloudPlaylists: { kugou: [], netease: [], qq: [] },
      toasts: [],
      coverVersion: 1,
      authVersion: 0,
    })
  }

  toast(message: string, tone: ToastItem['tone'] = 'info'): void {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    this.setState((s) => ({ ...s, toasts: [...s.toasts.slice(-3), { id, message, tone }] }))
    setTimeout(() => {
      this.setState((s) => ({ ...s, toasts: s.toasts.filter((t) => t.id !== id) }))
    }, 3400)
  }

  async bootstrap(): Promise<void> {
    if (!this.sseBound) {
      this.sseBound = true
      sseBridge.subscribe((ev) => {
        if (ev.type === 'like.updated') {
          this.applyLikeLocal(ev.trackKey, ev.level)
        } else if (ev.type === 'library.updated') {
          void this.refreshLocal(false)
        } else if (ev.type === 'cache.ready') {
          void this.refreshProviders()
        }
      })
    }

    await Promise.allSettled([
      this.refreshConfig(),
      this.refreshProviders(),
      this.refreshLocal(false),
      this.refreshLikes(),
      this.refreshPlaylists(),
    ])
    migrateLegacyBrowserHistory()
    this.setState({ initialized: true })
  }

  async refreshConfig(): Promise<void> {
    try {
      const res = await musicApi.getConfig()
      audioEngine.setQuality(res.config.onlineQuality)
      this.setState({ config: res.config })
    } catch {
      // ignore
    }
  }

  async saveConfig(patch: Partial<MusicConfig>): Promise<void> {
    const res = await musicApi.saveConfig(patch)
    audioEngine.setQuality(res.config.onlineQuality)
    this.setState({ config: res.config })
    if (patch.roots || patch.depth || patch.extensions) {
      await this.refreshLocal(true)
    }
    if (patch.onlineSources) {
      await this.refreshProviders()
    }
  }

  async refreshProviders(forcePlaylists = false): Promise<void> {
    try {
      const res = await musicApi.getProviders()
      const nextCache =
        res.cache && typeof res.cache.files === 'number' ? res.cache : this.state.cache
      this.setState({
        providers: res.providers || this.state.providers,
        cache: nextCache,
      })
      // Fallback cache fetch if server omitted cache
      if (!res.cache) {
        void musicApi
          .getCacheStats()
          .then((c) => {
            const stats = c.cache ?? (c as unknown as CacheStats)
            if (stats && typeof stats.files === 'number') this.setState({ cache: stats })
          })
          .catch(() => {})
      }
      // Load cloud playlists for logged-in enabled providers
      const enabled = this.state.config.onlineSources
      for (const p of enabled) {
        if (res.providers?.[p]?.loggedIn) {
          void this.refreshCloudPlaylists(p, forcePlaylists)
        } else {
          this.setState((s) => ({
            ...s,
            cloudPlaylists: { ...s.cloudPlaylists, [p]: [] },
          }))
        }
      }
    } catch {
      // ignore
    }
  }

  async refreshCloudPlaylists(provider: OnlineProvider, force = false): Promise<boolean> {
    try {
      const res = await musicApi.getMyCloudPlaylists(provider, force)
      this.setState((s) => ({
        ...s,
        cloudPlaylists: { ...s.cloudPlaylists, [provider]: res.playlists || [] },
      }))
      return true
    } catch (err) {
      if (force) {
        const msg = err instanceof Error ? err.message : '同步云端歌单失败'
        this.toast(msg, 'error')
      }
      return false
    }
  }

  async onProviderAuthenticated(provider: OnlineProvider): Promise<void> {
    for (const key of [...viewCache.cloudPlaylist.keys()]) {
      if (key.startsWith(`${provider}:`)) viewCache.cloudPlaylist.delete(key)
    }
    viewCache.discover.delete(provider)
    this.setState((s) => ({ ...s, authVersion: s.authVersion + 1 }))
    await this.refreshProviders(true)
  }

  async refreshLocal(forceScan = false): Promise<void> {
    this.setState({ localLoading: true })
    try {
      const res = await musicApi.getLibrary(forceScan)
      this.setState({
        localTracks: res.tracks || [],
        localTruncated: Boolean(res.truncated),
        localLoading: false,
      })
    } catch {
      this.setState({ localLoading: false })
    }
  }

  async refreshLikes(): Promise<void> {
    try {
      const res = await musicApi.getLikes()
      const map = res.levels ?? (res as unknown as { map?: Record<TrackKey, LikeLevel> }).map ?? {}
      this.setState({ likeLevels: map, likedTracks: res.tracks || [] })
    } catch {
      // ignore
    }
  }

  async refreshPlaylists(): Promise<void> {
    try {
      const res = await musicApi.listPlaylists()
      this.setState({ userPlaylists: res.playlists || [] })
    } catch {
      // ignore
    }
  }

  private applyLikeLocal(key: TrackKey, level: LikeLevel): void {
    this.setState((s) => {
      const nextLevels = { ...s.likeLevels }
      if (level === 0) delete nextLevels[key]
      else nextLevels[key] = level
      const nextLocal = s.localTracks.map((t) => (t.key === key ? { ...t, likeLevel: level } : t))
      return { ...s, likeLevels: nextLevels, localTracks: nextLocal }
    })
    audioEngine.patchTrackInQueue(key, { likeLevel: level })
  }

  async setTrackLike(track: UnifiedTrack, level: LikeLevel): Promise<void> {
    this.applyLikeLocal(track.key, level)
    try {
      await musicApi.setLike(track.key, level, toMetaSnapshot(track))
      void this.refreshLikes()
    } catch (err) {
      this.toast(err instanceof Error ? err.message : '红心操作失败', 'error')
      void this.refreshLikes()
    }
  }

  async cycleTrackLike(track: UnifiedTrack): Promise<void> {
    const cur = this.state.likeLevels[track.key] ?? track.likeLevel ?? 0
    const next = ((cur + 1) % 4) as LikeLevel
    await this.setTrackLike(track, next)
  }

  async createUserPlaylist(name: string, tracks: UnifiedTrack[] = []): Promise<UserPlaylist | null> {
    try {
      const items = tracks.map((tr) => ({ key: tr.key, meta: toMetaSnapshot(tr) }))
      const res = await musicApi.createPlaylist(name, items)
      await this.refreshPlaylists()
      this.toast(`已创建歌单「${res.playlist.name}」`, 'success')
      return res.playlist
    } catch (err) {
      this.toast(err instanceof Error ? err.message : '创建歌单失败', 'error')
      return null
    }
  }

  async addTracksToUserPlaylist(playlistId: string, tracks: UnifiedTrack[]): Promise<void> {
    try {
      await musicApi.updatePlaylist(playlistId, {
        add: tracks.map((tr) => ({ key: tr.key, meta: toMetaSnapshot(tr) })),
      })
      await this.refreshPlaylists()
      this.toast(`已添加 ${tracks.length} 首歌曲到歌单`, 'success')
    } catch (err) {
      this.toast(err instanceof Error ? err.message : '添加到歌单失败', 'error')
    }
  }

  bumpCoverVersion(): void {
    this.setState((s) => ({ ...s, coverVersion: s.coverVersion + 1 }))
  }
}

export const libraryStore = new LibraryStore()

// ── 4. Navigation & Modal Store ──────────────────────────────────────────
export type PrimaryRoute =
  | { view: 'discover' }
  | { view: 'search'; query: string }
  | { view: 'favorites' }
  | { view: 'recent' }
  | { view: 'local' }
  | { view: 'stats' }
  | { view: 'settings' }
  | { view: 'user-playlist'; id: string }
  | { view: 'cloud-playlist'; provider: OnlineProvider; id: string; name: string; kind?: string }
  | { view: 'toplist'; provider: OnlineProvider; list: TopListSummary }

export type ActiveModal =
  | null
  | { kind: 'tag-editor'; track: UnifiedTrack }
  | { kind: 'online-lyrics'; track: UnifiedTrack }
  | { kind: 'qr-login'; provider: OnlineProvider }
  | { kind: 'folder-browser'; onSelect: (dir: string) => void }
  | { kind: 'duplicates-trash' }
  | { kind: 'onboarding' }
  | { kind: 'create-playlist'; seedTracks?: UnifiedTrack[] }

export interface NavState {
  route: PrimaryRoute
  searchInput: string
  searchHistory: string[]
  nowPlayingOpen: boolean
  queueDrawerOpen: boolean
  railDrawerOpen: boolean
  modal: ActiveModal
}

const SEARCH_HIST_KEY = 'dsh-music.searchHistory.v2'
const LEGACY_SEARCH_HIST_KEY = 'dsh-music.search-history'
const LEGACY_ONLINE_HIST_KEY = 'mu.onlineHistory'
const MIGRATED_V2_KEY = 'dsh-music.migrated.v2'

function loadSearchHistory(): string[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(SEARCH_HIST_KEY) ?? localStorage.getItem(LEGACY_SEARCH_HIST_KEY)
    const arr = raw ? JSON.parse(raw) : []
    return Array.isArray(arr) ? arr.filter((s): s is string => typeof s === 'string').slice(0, 12) : []
  } catch {
    return []
  }
}

export function migrateLegacyBrowserHistory(): void {
  if (typeof localStorage === 'undefined') return
  try {
    if (localStorage.getItem(MIGRATED_V2_KEY) === '1') return
    const raw = localStorage.getItem(LEGACY_ONLINE_HIST_KEY)
    if (raw) {
      const items = JSON.parse(raw)
      if (Array.isArray(items)) {
        for (const it of items.slice(0, 40).reverse()) {
          const provider = typeof it?.provider === 'string' ? it.provider : ''
          const id = typeof it?.id === 'string' ? it.id : ''
          if (provider && id) {
            void musicApi
              .recordHistory(`online:${provider}:${id}`, {
                title: String(it.title || id),
                artist: String(it.artist || ''),
                album: String(it.album || ''),
                coverUrl: String(it.coverUrl || ''),
                durationSec: Number(it.durationSec) || 0,
              })
              .catch(() => {})
          }
        }
      }
    }
    localStorage.setItem(MIGRATED_V2_KEY, '1')
  } catch {
    // non-fatal
  }
}

interface LayoutServiceLike {
  selectPanel?: (id: string) => void
}

let dshLayoutService: LayoutServiceLike | null = null

export function bindDshLayoutService(service: LayoutServiceLike | null): void {
  dshLayoutService = service
}

class NavStore extends ExternalStore<NavState> {
  constructor() {
    super({
      route: { view: 'discover' },
      searchInput: '',
      searchHistory: loadSearchHistory(),
      nowPlayingOpen: false,
      queueDrawerOpen: false,
      railDrawerOpen: false,
      modal: null,
    })
  }

  navigate(route: PrimaryRoute): void {
    this.setState({ route, railDrawerOpen: false })
  }

  setSearchInput(val: string): void {
    this.setState({ searchInput: val })
  }

  submitSearch(query: string): void {
    const clean = query.trim()
    if (!clean) return
    const nextHist = [clean, ...this.state.searchHistory.filter((h) => h !== clean)].slice(0, 12)
    try {
      localStorage.setItem(SEARCH_HIST_KEY, JSON.stringify(nextHist))
    } catch {
      // ignore
    }
    this.setState({
      searchInput: clean,
      searchHistory: nextHist,
      route: { view: 'search', query: clean },
      nowPlayingOpen: false,
      railDrawerOpen: false,
    })
  }

  clearSearchHistory(): void {
    try {
      localStorage.removeItem(SEARCH_HIST_KEY)
    } catch {
      // ignore
    }
    this.setState({ searchHistory: [] })
  }

  openNowPlaying(open = true): void {
    this.setState({ nowPlayingOpen: open })
  }

  toggleQueueDrawer(open?: boolean): void {
    this.setState((s) => ({ ...s, queueDrawerOpen: open !== undefined ? open : !s.queueDrawerOpen }))
  }

  setRailDrawer(open: boolean): void {
    this.setState({ railDrawerOpen: open })
  }

  openModal(modal: ActiveModal): void {
    this.setState({ modal })
  }

  /** Jump from any DSH conversation panel directly into Music Panel (optionally opening NowPlaying). */
  openMusicPanel(withNowPlaying = false): void {
    try {
      dshLayoutService?.selectPanel?.('music')
    } catch {
      // ignore
    }
    if (withNowPlaying) {
      this.setState({ nowPlayingOpen: true })
    }
  }

  /** Ask DSH AI about a track by switching back to chat & pre-filling/copying prompt. */
  askAiAboutTrack(track: UnifiedTrack): void {
    const prompt = `聊聊这首歌：《${track.title}》- ${track.artist || '未知歌手'}${track.album ? `（专辑：${track.album}）` : ''}，介绍一下创作背景、风格亮点，并帮我推荐几首类似氛围的曲目。`
    try {
      void navigator.clipboard?.writeText(prompt)
      dshLayoutService?.selectPanel?.('chat')
    } catch {
      // ignore
    }
    libraryStore.toast('已复制 AI 提问词并切换会话，直接粘贴发送即可', 'success')
  }
}

export const navStore = new NavStore()

// ── 5. Client In-Memory View Cache (0ms instant tab switching) ───────────
export interface DiscoverCacheEntry {
  daily: UnifiedTrack[]
  toplists: TopListSummary[]
  recPlaylists: OnlinePlaylistSummary[]
  fetchedAt: number
}

export const viewCache = {
  discover: new Map<OnlineProvider, DiscoverCacheEntry>(),
  recentQuick: null as UnifiedTrack[] | null,
  cloudPlaylist: new Map<string, { tracks: UnifiedTrack[]; fetchedAt: number }>(),
  toplist: new Map<string, { tracks: UnifiedTrack[]; fetchedAt: number }>(),
  recentTab: new Map<string, { tracks: UnifiedTrack[]; fetchedAt: number }>(),
  stats: new Map<string, { data: unknown; fetchedAt: number }>(),
}

