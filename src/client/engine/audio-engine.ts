/**
 * Web-Browser-First Audio Engine (Singleton surviving panel unmount & HMR).
 *
 * Key design choices (aligned with User Decision #6: Web Browser only):
 * - Native HTTP 206 Range streaming (`<audio src="/music/online/stream?...">`) for instant ~400ms start;
 *   DSH Host concurrently tees the stream to the 10GB disk cache, so subsequent plays & seeks are instant.
 * - Independent GainNode (volume 0..1 + smooth Focus Ducking to 25% + 3s fade-out on Sleep Timer).
 * - Lazy WebAudio AnalyserNode initialized only on user playback gesture.
 * - Split subscription channels: low-frequency `subscribeState` vs high-frequency `subscribeTime`.
 * - Last.fm listening rule reporting to `/music/listen` + unified `/music/history` + `/music/state`.
 */

import type {
  PlayLoop,
  PlayOrder,
  PlayerRuntimeSnapshot,
  PlaybackPersistedState,
  TrackKey,
  TrackMetaSnapshot,
  UnifiedTrack,
} from '../../shared/types.ts'
import { playThresholdSeconds, toMetaSnapshot, trackFromSnapshot } from '../../shared/track.ts'
import { localCoverUrl, musicApi, onlineCoverProxyUrl, streamUrlForTrack } from '../api/music-client.ts'

export interface PlaybackStateSnapshot {
  queue: UnifiedTrack[]
  index: number
  currentTrack: UnifiedTrack | null
  playing: boolean
  loading: boolean
  loop: PlayLoop
  order: PlayOrder
  volume: number
  muted: boolean
  ducked: boolean
  sleepTimerEndsAt: number | null
  error: string
  isLeader: boolean
  /** Mirrors another leader tab when `isLeader === false`. */
  remoteState: PlayerRuntimeSnapshot | null
}

export interface PlaybackTimeSnapshot {
  currentTime: number
  duration: number
  buffered: number
}

type Listener = () => void

const MAX_CONSECUTIVE_ERRORS = 4
const PERSIST_DEBOUNCE_MS = 1800

class MusicAudioEngine {
  private audio: HTMLAudioElement | null = null
  private audioCtx: AudioContext | null = null
  private sourceNode: MediaElementAudioSourceNode | null = null
  private gainNode: GainNode | null = null
  private analyser: AnalyserNode | null = null
  private freqBins: Uint8Array<ArrayBuffer> | null = null

  private state: PlaybackStateSnapshot = {
    queue: [],
    index: -1,
    currentTrack: null,
    playing: false,
    loading: false,
    loop: 'all',
    order: 'list',
    volume: 0.85,
    muted: false,
    ducked: false,
    sleepTimerEndsAt: null,
    error: '',
    isLeader: true,
    remoteState: null,
  }

  private time: PlaybackTimeSnapshot = {
    currentTime: 0,
    duration: 0,
    buffered: 0,
  }

  private stateListeners = new Set<Listener>()
  private timeListeners = new Set<Listener>()
  private remoteCommandSender: ((action: string, payload?: Record<string, unknown>) => void) | null = null
  private onStateBroadcast: ((snap: PlayerRuntimeSnapshot) => void) | null = null

  private preferredQuality = 'high'
  private consecutiveErrors = 0
  private primedKey = ''
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private sleepTimerHandle: ReturnType<typeof setTimeout> | null = null

  // Last.fm listening tracker
  private listenedKey: TrackKey = ''
  private listenedMeta: TrackMetaSnapshot | null = null
  private listenedSec = 0
  private listenedCounted = false
  private lastTickAt = 0

  getState = (): PlaybackStateSnapshot => this.state
  getTime = (): PlaybackTimeSnapshot => this.time

  subscribeState = (fn: Listener): (() => void) => {
    this.stateListeners.add(fn)
    return () => this.stateListeners.delete(fn)
  }

  subscribeTime = (fn: Listener): (() => void) => {
    this.timeListeners.add(fn)
    return () => this.timeListeners.delete(fn)
  }

  private emitState(): void {
    this.state = {
      ...this.state,
      currentTrack:
        this.state.index >= 0 && this.state.index < this.state.queue.length
          ? this.state.queue[this.state.index]!
          : null,
    }
    for (const fn of this.stateListeners) {
      try {
        fn()
      } catch {
        // isolate subscriber errors
      }
    }
    if (this.state.isLeader) {
      const snap = this.getRuntimeSnapshot()
      this.onStateBroadcast?.(snap)
      void musicApi.reportRuntimeSnapshot(snap).catch(() => {})
    }
  }

  private emitTime(): void {
    this.time = { ...this.time }
    for (const fn of this.timeListeners) {
      try {
        fn()
      } catch {
        // isolate
      }
    }
  }

  setQuality(quality: string): void {
    this.preferredQuality = quality || 'high'
  }

  bindTabHooks(
    onBroadcast: (snap: PlayerRuntimeSnapshot) => void,
    remoteSender: (action: string, payload?: Record<string, unknown>) => void,
  ): void {
    this.onStateBroadcast = onBroadcast
    this.remoteCommandSender = remoteSender
  }

  setLeader(leader: boolean): void {
    if (this.state.isLeader === leader) return
    this.state.isLeader = leader
    if (!leader && this.audio && !this.audio.paused) {
      this.audio.pause()
      this.state.playing = false
    }
    if (leader) {
      this.state.remoteState = null
    }
    this.emitState()
  }

  applyRemoteSnapshot(remote: PlayerRuntimeSnapshot): void {
    if (this.state.isLeader) return
    this.state.remoteState = remote
    this.state.playing = remote.playing
    this.state.loading = remote.loading
    this.state.loop = remote.loop
    this.state.order = remote.order
    this.state.volume = remote.volume
    this.state.muted = remote.muted
    this.state.sleepTimerEndsAt = remote.sleepTimerEndsAt
    if (remote.currentTrack) {
      const tr = trackFromSnapshot(remote.currentTrack)
      this.state.currentTrack = tr
      if (this.state.queue.length === 0) {
        this.state.queue = [tr]
        this.state.index = 0
      }
    }
    this.time = {
      currentTime: remote.currentTime,
      duration: remote.duration,
      buffered: remote.duration,
    }
    this.emitState()
    this.emitTime()
  }

  attachAudioElement(el: HTMLAudioElement | null): void {
    if (this.audio === el) return
    if (this.audio) {
      this.detachListeners(this.audio)
    }
    this.audio = el
    if (!el) return

    el.crossOrigin = 'anonymous'
    el.preload = 'metadata'
    el.volume = this.state.muted ? 0 : this.effectiveGain()

    el.addEventListener('timeupdate', this.handleTimeUpdate)
    el.addEventListener('durationchange', this.handleDurationChange)
    el.addEventListener('loadedmetadata', this.handleDurationChange)
    el.addEventListener('playing', this.handlePlaying)
    el.addEventListener('pause', this.handlePause)
    el.addEventListener('waiting', this.handleWaiting)
    el.addEventListener('canplay', this.handleCanPlay)
    el.addEventListener('ended', this.handleEnded)
    el.addEventListener('error', this.handleError)
    el.addEventListener('progress', this.handleProgress)

    this.bindMediaSession()
  }

  private detachListeners(el: HTMLAudioElement): void {
    el.removeEventListener('timeupdate', this.handleTimeUpdate)
    el.removeEventListener('durationchange', this.handleDurationChange)
    el.removeEventListener('loadedmetadata', this.handleDurationChange)
    el.removeEventListener('playing', this.handlePlaying)
    el.removeEventListener('pause', this.handlePause)
    el.removeEventListener('waiting', this.handleWaiting)
    el.removeEventListener('canplay', this.handleCanPlay)
    el.removeEventListener('ended', this.handleEnded)
    el.removeEventListener('error', this.handleError)
    el.removeEventListener('progress', this.handleProgress)
  }

  private ensureAudioGraph(): void {
    if (!this.audio || this.audioCtx || typeof window === 'undefined') return
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    try {
      const ctx = new Ctx()
      const src = ctx.createMediaElementSource(this.audio)
      const gain = ctx.createGain()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 64
      analyser.smoothingTimeConstant = 0.78
      gain.gain.value = this.state.muted ? 0 : this.effectiveGain()
      src.connect(gain)
      gain.connect(analyser)
      analyser.connect(ctx.destination)
      this.audio.volume = 1
      this.audioCtx = ctx
      this.sourceNode = src
      this.gainNode = gain
      this.analyser = analyser
      this.freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
    } catch {
      // Fallback safely to native HTMLAudioElement volume
    }
  }

  private effectiveGain(): number {
    const base = Math.max(0, Math.min(1, this.state.volume))
    return this.state.ducked ? base * 0.25 : base
  }

  private applyOutputGain(rampMs = 120): void {
    const target = this.state.muted ? 0 : this.effectiveGain()
    if (this.gainNode && this.audioCtx) {
      try {
        const now = this.audioCtx.currentTime
        this.gainNode.gain.cancelScheduledValues(now)
        this.gainNode.gain.setTargetAtTime(target, now, Math.max(0.01, rampMs / 1000 / 3))
        return
      } catch {
        // fallback
      }
    }
    if (this.audio) {
      this.audio.volume = target
    }
  }

  getSpectrumLevels(bars = 12): number[] {
    if (!this.state.playing || !this.analyser || !this.freqBins) {
      return new Array(bars).fill(0)
    }
    this.analyser.getByteFrequencyData(this.freqBins)
    const step = Math.max(1, Math.floor(this.freqBins.length / bars))
    const out: number[] = []
    for (let i = 0; i < bars; i++) {
      const val = this.freqBins[Math.min(this.freqBins.length - 1, i * step)] ?? 0
      out.push(val / 255)
    }
    return out
  }

  private handleTimeUpdate = (): void => {
    if (!this.audio) return
    const ct = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0
    const dur =
      Number.isFinite(this.audio.duration) && this.audio.duration > 0
        ? this.audio.duration
        : this.state.currentTrack?.durationSec || 0
    this.time.currentTime = ct
    this.time.duration = dur

    // Accumulate real listening seconds
    if (!this.audio.paused && this.state.currentTrack) {
      const now = Date.now()
      if (this.lastTickAt > 0) {
        const delta = Math.min(2, Math.max(0, (now - this.lastTickAt) / 1000))
        this.listenedSec += delta
        const threshold = playThresholdSeconds(dur)
        if (!this.listenedCounted && this.listenedSec >= threshold) {
          this.listenedCounted = true
          this.flushListen(true)
        }
      }
      this.lastTickAt = now
    }

    // Prime next online track when past 55% so switching is seamless
    if (dur > 10 && ct / dur > 0.55) {
      this.primeNextTrack()
    }

    this.emitTime()
  }

  private handleDurationChange = (): void => {
    if (!this.audio) return
    const dur =
      Number.isFinite(this.audio.duration) && this.audio.duration > 0
        ? this.audio.duration
        : this.state.currentTrack?.durationSec || 0
    this.time.duration = dur
    this.emitTime()
  }

  private handleProgress = (): void => {
    if (!this.audio) return
    try {
      if (this.audio.buffered.length > 0) {
        this.time.buffered = this.audio.buffered.end(this.audio.buffered.length - 1)
        this.emitTime()
      }
    } catch {
      // ignore
    }
  }

  private handlePlaying = (): void => {
    this.consecutiveErrors = 0
    this.state.playing = true
    this.state.loading = false
    this.state.error = ''
    this.lastTickAt = Date.now()
    this.updateMediaSession()
    this.emitState()
  }

  private handlePause = (): void => {
    this.flushListen(false)
    this.lastTickAt = 0
    this.state.playing = false
    this.state.loading = false
    this.emitState()
    this.schedulePersist()
  }

  private handleWaiting = (): void => {
    this.state.loading = true
    this.emitState()
  }

  private handleCanPlay = (): void => {
    if (this.state.loading) {
      this.state.loading = false
      this.emitState()
    }
  }

  private handleEnded = (): void => {
    this.flushListen(false)
    this.lastTickAt = 0
    if (this.state.loop === 'one') {
      this.seek(0)
      void this.resume()
      return
    }
    const nextIdx = this.computeNextIndex(1, true)
    if (nextIdx === -1) {
      this.state.playing = false
      this.emitState()
      return
    }
    void this.playIndex(nextIdx)
  }

  private handleError = (): void => {
    const tr = this.state.currentTrack
    this.state.loading = false
    this.state.playing = false
    this.state.error = tr ? `无法播放「${tr.title}」` : '音频加载失败'
    this.emitState()

    this.consecutiveErrors += 1
    if (this.consecutiveErrors < MAX_CONSECUTIVE_ERRORS && this.state.queue.length > 1) {
      const nextIdx = this.computeNextIndex(1, true)
      if (nextIdx !== -1 && nextIdx !== this.state.index) {
        setTimeout(() => {
          void this.playIndex(nextIdx)
        }, 500)
      }
    }
  }

  private primeNextTrack(): void {
    const nextIdx = this.computeNextIndex(1, false)
    if (nextIdx < 0 || nextIdx >= this.state.queue.length) return
    const next = this.state.queue[nextIdx]!
    if (next.source === 'local' || !next.providerId || next.key === this.primedKey) return
    this.primedKey = next.key
    void musicApi.primeOnline(next.source, next.providerId, toMetaSnapshot(next)).catch(() => {})
  }

  private flushListen(countedNow: boolean): void {
    if (!this.listenedKey) return
    const sec = Math.round(this.listenedSec * 10) / 10
    if (sec < 1 && !countedNow) return
    const key = this.listenedKey
    const meta = this.listenedMeta ?? undefined
    this.listenedSec = 0
    void musicApi.reportListen({ key, seconds: sec, counted: countedNow, meta }).catch(() => {})
  }

  private resetListenTracker(track: UnifiedTrack | null): void {
    this.flushListen(false)
    this.listenedKey = track?.key ?? ''
    this.listenedMeta = track ? toMetaSnapshot(track) : null
    this.listenedSec = 0
    this.listenedCounted = false
    this.lastTickAt = 0
  }

  private computeNextIndex(dir: 1 | -1, automatic: boolean): number {
    const len = this.state.queue.length
    if (len === 0) return -1
    if (len === 1) return this.state.loop === 'all' || !automatic ? 0 : -1
    if (this.state.order === 'random') {
      let pick = Math.floor(Math.random() * len)
      if (pick === this.state.index) pick = (pick + 1) % len
      return pick
    }
    const candidate = this.state.index + dir
    if (candidate >= 0 && candidate < len) return candidate
    if (this.state.loop === 'all' || !automatic) {
      return (candidate + len) % len
    }
    return -1
  }

  // ── Public Playback API ──────────────────────────────────────────────
  async playTracks(tracks: UnifiedTrack[], startIndex = 0): Promise<void> {
    if (!tracks.length) return
    if (!this.state.isLeader && this.remoteCommandSender) {
      this.remoteCommandSender('play_tracks', { tracks, startIndex })
      return
    }
    const clamped = Math.max(0, Math.min(tracks.length - 1, startIndex))
    this.state.queue = tracks.slice()
    this.consecutiveErrors = 0
    await this.playIndex(clamped)
  }

  async playIndex(index: number, startSec = 0, autoplay = true): Promise<void> {
    if (!this.state.isLeader && this.remoteCommandSender) {
      this.remoteCommandSender('play_index', { index, startSec })
      return
    }
    if (index < 0 || index >= this.state.queue.length) return
    const track = this.state.queue[index]!
    this.resetListenTracker(track)
    this.state.index = index
    this.state.currentTrack = track
    this.state.error = ''
    this.state.loading = autoplay
    this.time = { currentTime: startSec, duration: track.durationSec || 0, buffered: 0 }
    this.primedKey = ''
    this.emitState()
    this.emitTime()

    if (!this.audio) return
    const url = streamUrlForTrack(track, this.preferredQuality)
    this.audio.src = url
    this.audio.load()
    if (startSec > 0) {
      try {
        this.audio.currentTime = startSec
      } catch {
        // will seek after metadata if needed
      }
    }

    // Record unified history right on playback start
    if (autoplay) {
      void musicApi.recordHistory(track.key, toMetaSnapshot(track)).catch(() => {})
      this.ensureAudioGraph()
      if (this.audioCtx?.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {})
      }
      this.applyOutputGain(80)
      try {
        await this.audio.play()
      } catch (err) {
        this.state.loading = false
        this.state.playing = false
        this.state.error = err instanceof Error ? err.message : '浏览器阻止了自动播放，请点击播放按钮'
        this.emitState()
      }
    }
    this.schedulePersist()
  }

  async resume(): Promise<void> {
    if (!this.state.isLeader && this.remoteCommandSender) {
      this.remoteCommandSender('resume')
      return
    }
    if (!this.audio) return
    if (!this.audio.src && this.state.currentTrack) {
      await this.playIndex(this.state.index, this.time.currentTime, true)
      return
    }
    this.ensureAudioGraph()
    if (this.audioCtx?.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {})
    }
    this.applyOutputGain(80)
    try {
      await this.audio.play()
    } catch {
      this.state.playing = false
      this.emitState()
    }
  }

  pause(): void {
    if (!this.state.isLeader && this.remoteCommandSender) {
      this.remoteCommandSender('pause')
      return
    }
    if (this.audio && !this.audio.paused) {
      this.audio.pause()
    } else {
      this.state.playing = false
      this.emitState()
    }
  }

  toggle(): void {
    if (this.state.playing) this.pause()
    else void this.resume()
  }

  next(): void {
    if (!this.state.isLeader && this.remoteCommandSender) {
      this.remoteCommandSender('next')
      return
    }
    const idx = this.computeNextIndex(1, false)
    if (idx !== -1) void this.playIndex(idx)
  }

  previous(): void {
    if (!this.state.isLeader && this.remoteCommandSender) {
      this.remoteCommandSender('previous')
      return
    }
    if (this.time.currentTime > 4) {
      this.seek(0)
      return
    }
    const idx = this.computeNextIndex(-1, false)
    if (idx !== -1) void this.playIndex(idx)
  }

  seek(sec: number): void {
    if (!this.state.isLeader && this.remoteCommandSender) {
      this.remoteCommandSender('seek', { positionSec: sec })
      return
    }
    const dur = this.time.duration || this.state.currentTrack?.durationSec || 0
    const clamped = Math.max(0, dur > 0 ? Math.min(dur, sec) : Math.max(0, sec))
    if (this.audio) {
      try {
        this.audio.currentTime = clamped
      } catch {
        // ignore if not loaded yet
      }
    }
    this.time.currentTime = clamped
    this.emitTime()
    this.schedulePersist()
  }

  setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1, Number(vol)))
    this.state.volume = clamped
    if (clamped > 0 && this.state.muted) this.state.muted = false
    this.applyOutputGain(80)
    this.emitState()
    this.schedulePersist()
  }

  toggleMute(): void {
    this.state.muted = !this.state.muted
    this.applyOutputGain(80)
    this.emitState()
    this.schedulePersist()
  }

  toggleDucking(force?: boolean): void {
    this.state.ducked = force !== undefined ? force : !this.state.ducked
    this.applyOutputGain(300)
    this.emitState()
  }

  cycleLoop(): void {
    const seq: PlayLoop[] = ['all', 'one', 'none']
    this.state.loop = seq[(seq.indexOf(this.state.loop) + 1) % seq.length]!
    this.emitState()
    this.schedulePersist()
  }

  setMode(opts: { loop?: PlayLoop; order?: PlayOrder }): void {
    if (opts.loop) this.state.loop = opts.loop
    if (opts.order) this.state.order = opts.order
    this.emitState()
    this.schedulePersist()
  }

  toggleOrder(): void {
    this.state.order = this.state.order === 'list' ? 'random' : 'list'
    this.emitState()
    this.schedulePersist()
  }

  setSleepTimer(minutes: number): void {
    if (this.sleepTimerHandle) {
      clearTimeout(this.sleepTimerHandle)
      this.sleepTimerHandle = null
    }
    const mins = Math.max(0, Math.min(480, Math.round(minutes)))
    if (mins <= 0) {
      this.state.sleepTimerEndsAt = null
      this.emitState()
      return
    }
    const ms = mins * 60 * 1000
    this.state.sleepTimerEndsAt = Date.now() + ms
    this.emitState()
    this.sleepTimerHandle = setTimeout(() => {
      this.sleepTimerHandle = null
      this.state.sleepTimerEndsAt = null
      // 2.5s smooth fade-out before pausing
      if (this.gainNode && this.audioCtx) {
        try {
          const now = this.audioCtx.currentTime
          this.gainNode.gain.setTargetAtTime(0, now, 0.8)
        } catch {
          // ignore
        }
      }
      setTimeout(() => {
        this.pause()
        this.applyOutputGain(50)
      }, 2500)
    }, ms)
  }

  insertNext(tracks: UnifiedTrack[]): void {
    if (!tracks.length) return
    const existing = new Set(tracks.map((t) => t.key))
    const currentKey = this.state.currentTrack?.key
    const filtered = this.state.queue.filter((t) => t.key === currentKey || !existing.has(t.key))
    const curIdx = currentKey ? filtered.findIndex((t) => t.key === currentKey) : -1
    const insertAt = curIdx >= 0 ? curIdx + 1 : 0
    const nextTracks = tracks.filter((t) => t.key !== currentKey)
    filtered.splice(insertAt, 0, ...nextTracks)
    this.state.queue = filtered
    this.state.index = curIdx >= 0 ? curIdx : 0
    this.emitState()
    this.schedulePersist()
  }

  enqueue(tracks: UnifiedTrack[]): void {
    if (!tracks.length) return
    const existing = new Set(this.state.queue.map((t) => t.key))
    const fresh = tracks.filter((t) => !existing.has(t.key))
    if (!fresh.length) return
    this.state.queue = [...this.state.queue, ...fresh]
    if (this.state.index < 0) this.state.index = 0
    this.emitState()
    this.schedulePersist()
  }

  removeFromQueue(index: number): void {
    if (index < 0 || index >= this.state.queue.length) return
    const nextQueue = this.state.queue.slice()
    nextQueue.splice(index, 1)
    const wasCurrent = index === this.state.index
    let nextIdx = this.state.index
    if (index < this.state.index) nextIdx -= 1
    if (nextIdx >= nextQueue.length) nextIdx = nextQueue.length - 1
    this.state.queue = nextQueue
    this.state.index = nextIdx
    if (wasCurrent) {
      if (nextIdx >= 0) void this.playIndex(nextIdx, 0, this.state.playing)
      else {
        this.pause()
        this.emitState()
      }
    } else {
      this.emitState()
    }
    this.schedulePersist()
  }

  reorderQueue(fromIndex: number, toIndex: number): void {
    const len = this.state.queue.length
    if (fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex) return
    const currentKey = this.state.currentTrack?.key
    const nextQueue = this.state.queue.slice()
    const [moved] = nextQueue.splice(fromIndex, 1)
    nextQueue.splice(toIndex, 0, moved!)
    this.state.queue = nextQueue
    if (currentKey) {
      this.state.index = nextQueue.findIndex((t) => t.key === currentKey)
    }
    this.emitState()
    this.schedulePersist()
  }

  clearQueue(): void {
    this.pause()
    this.resetListenTracker(null)
    this.state.queue = []
    this.state.index = -1
    this.state.currentTrack = null
    this.time = { currentTime: 0, duration: 0, buffered: 0 }
    if (this.audio) {
      this.audio.removeAttribute('src')
      this.audio.load()
    }
    this.emitState()
    this.emitTime()
    this.schedulePersist()
  }

  /** Sync updated track metadata (e.g., after tag edit or like change) into active queue. */
  patchTrackInQueue(key: TrackKey, patch: Partial<UnifiedTrack>): void {
    let changed = false
    const next = this.state.queue.map((t) => {
      if (t.key !== key) return t
      changed = true
      return { ...t, ...patch }
    })
    if (changed) {
      this.state.queue = next
      this.emitState()
    }
  }

  getRuntimeSnapshot(): PlayerRuntimeSnapshot {
    const track = this.state.currentTrack
    return {
      playing: this.state.playing,
      loading: this.state.loading,
      currentTrack: track ? toMetaSnapshot(track) : null,
      queueLength: this.state.queue.length,
      index: this.state.index,
      currentTime: Math.round(this.time.currentTime * 10) / 10,
      duration: Math.round(this.time.duration * 10) / 10,
      volume: this.state.volume,
      muted: this.state.muted,
      loop: this.state.loop,
      order: this.state.order,
      sleepTimerEndsAt: this.state.sleepTimerEndsAt,
    }
  }

  async restoreFromHost(autoResume = false): Promise<void> {
    try {
      const res = await musicApi.getPlaybackState()
      const saved = res.state
      if (!saved || !Array.isArray(saved.queue) || saved.queue.length === 0) return
      const restored: UnifiedTrack[] = saved.queue.map((key) => {
        const meta = saved.meta?.[key]
        if (meta) return trackFromSnapshot(meta)
        return trackFromSnapshot({
          key,
          source: key.startsWith('online:kugou:')
            ? 'kugou'
            : key.startsWith('online:netease:')
              ? 'netease'
              : key.startsWith('online:qq:')
                ? 'qq'
                : 'local',
          title: key,
          artist: '',
          album: '',
          durationSec: 0,
        })
      })
      this.state.queue = restored
      this.state.loop = saved.loop || 'all'
      this.state.order = saved.order || 'list'
      if (typeof saved.volume === 'number') this.state.volume = Math.max(0, Math.min(1, saved.volume))
      if (typeof saved.muted === 'boolean') this.state.muted = saved.muted
      const idx = Math.max(0, Math.min(restored.length - 1, saved.index || 0))
      await this.playIndex(idx, saved.positionSec || 0, autoResume)
    } catch {
      // non-fatal on startup
    }
  }

  private schedulePersist(): void {
    if (!this.state.isLeader) return
    if (this.persistTimer) clearTimeout(this.persistTimer)
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistNow()
    }, PERSIST_DEBOUNCE_MS)
  }

  persistNow(): void {
    if (!this.state.isLeader) return
    const meta: Record<TrackKey, TrackMetaSnapshot> = {}
    for (const tr of this.state.queue.slice(0, 500)) {
      meta[tr.key] = toMetaSnapshot(tr)
    }
    const payload: PlaybackPersistedState = {
      queue: this.state.queue.slice(0, 500).map((t) => t.key),
      index: this.state.index,
      positionSec: Math.round(this.time.currentTime * 10) / 10,
      durationSec: Math.round(this.time.duration * 10) / 10,
      loop: this.state.loop,
      order: this.state.order,
      volume: this.state.volume,
      muted: this.state.muted,
      updatedAt: Date.now(),
      meta,
    }
    void musicApi.savePlaybackState(payload).catch(() => {})
  }

  flushOnHide(): void {
    this.flushListen(false)
    this.persistNow()
  }

  suspend(): void {
    this.flushOnHide()
    if (this.audio && !this.audio.paused) {
      this.audio.pause()
    }
  }

  private bindMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    try {
      ms.setActionHandler('play', () => void this.resume())
      ms.setActionHandler('pause', () => this.pause())
      ms.setActionHandler('previoustrack', () => this.previous())
      ms.setActionHandler('nexttrack', () => this.next())
      ms.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') this.seek(details.seekTime)
      })
    } catch {
      // some browsers omit handlers
    }
  }

  private updateMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') {
      return
    }
    const tr = this.state.currentTrack
    if (!tr) return
    const cover =
      tr.coverUrl
        ? onlineCoverProxyUrl(tr.coverUrl)
        : tr.source === 'local' && tr.hasCover && tr.absPath
          ? localCoverUrl(tr.absPath)
          : ''
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: tr.title,
        artist: tr.artist,
        album: tr.album,
        artwork: cover ? [{ src: cover, sizes: '512x512', type: 'image/jpeg' }] : [],
      })
    } catch {
      // ignore
    }
  }
}

const GLOBAL_KEY = '__dshMusicEngineV2__'

export function getAudioEngine(): MusicAudioEngine {
  const g = globalThis as unknown as Record<string, MusicAudioEngine | undefined>
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = new MusicAudioEngine()
  }
  return g[GLOBAL_KEY]!
}

export const audioEngine = getAudioEngine()
