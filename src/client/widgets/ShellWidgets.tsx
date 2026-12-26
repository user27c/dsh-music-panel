/**
 * DSH Shell Widgets mounted outside the main MusicPanel:
 * - `AudioRuntimeHost` (`shell.overlay` order 15): resident `<audio>`, SSE bridge, TabCoordinator, auto-restore
 * - `MusicNavBadge` (`sidebar.panellist`): clean note icon + playing pulse dot strictly inside slot bounds
 * - `HeaderNowPlayingPill` (`conversation.session.header.utilities`): 2-line lyric + hover prev/play/next controls
 * - `ComposerLyrics` (`conversation.input.dock`) & `ComposerCluster` (`conversation.input.right`)
 * - `PluginQuickConfig` (`plugins.row.config`)
 * - `PanelErrorBoundary` & `SilentBoundary`
 */

import { Component, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { audioEngine } from '../engine/audio-engine.ts'
import { sseBridge } from '../engine/sse-bridge.ts'
import { tabCoordinator } from '../engine/tab-coordinator.ts'
import { libraryStore, lyricStore, navStore, prefsStore, useStore } from '../store/stores.ts'
import { MusicNoteIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon, QueueIcon } from '../components/ui/Icons.tsx'
import { CoverArt } from '../components/ui/Primitives.tsx'

export interface DshAudioHubState {
  activeSource: 'music' | 'ximalaya'
  musicPlaying: boolean
  musicHasTrack: boolean
  ximalayaPlaying: boolean
  ximalayaHasTrack: boolean
}

declare global {
  interface Window {
    __dshAudioHub__?: DshAudioHubState
  }
}

export function getDshAudioHub(): DshAudioHubState {
  if (typeof window === 'undefined') {
    return {
      activeSource: 'music',
      musicPlaying: false,
      musicHasTrack: false,
      ximalayaPlaying: false,
      ximalayaHasTrack: false,
    }
  }
  if (!window.__dshAudioHub__) {
    window.__dshAudioHub__ = {
      activeSource: 'music',
      musicPlaying: false,
      musicHasTrack: false,
      ximalayaPlaying: false,
      ximalayaHasTrack: false,
    }
  }
  return window.__dshAudioHub__
}

export function notifyDshAudioHub(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('dsh:audio-hub-change'))
  }
}

export function claimDshAudioFocus(source: 'music' | 'ximalaya'): void {
  const hub = getDshAudioHub()
  hub.activeSource = source
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('dsh:audio-claim', { detail: { source } }))
    window.dispatchEvent(new CustomEvent('dsh:audio-hub-change'))
  }
}

export function resolveHeaderPillOwner(hub: DshAudioHubState): 'music' | 'ximalaya' | null {
  if (hub.ximalayaPlaying && !hub.musicPlaying) return 'ximalaya'
  if (hub.musicPlaying && !hub.ximalayaPlaying) return 'music'
  if (hub.activeSource === 'ximalaya' && hub.ximalayaHasTrack) return 'ximalaya'
  if (hub.activeSource === 'music' && hub.musicHasTrack) return 'music'
  if (hub.ximalayaHasTrack) return 'ximalaya'
  if (hub.musicHasTrack) return 'music'
  return null
}

export class SilentBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

export class PanelErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="mp-root" style={{ alignItems: 'center', justifyContent: 'center' }}>
          <div className="mp-empty">
            <div className="mp-empty-title">音乐面板发生异常</div>
            <div className="mp-empty-desc">{this.state.error.message}</div>
            <button
              type="button"
              className="mp-btn mp-btn-primary"
              onClick={() => this.setState({ error: null })}
            >
              重新加载面板
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

/**
 * Resident audio & SSE host mounted in `shell.overlay` (stays alive across all DSH panels).
 */
export function AudioRuntimeHost() {
  const audioRef = useRef<HTMLAudioElement>(null)
  const bootedRef = useRef(false)

  useEffect(() => {
    audioEngine.attachAudioElement(audioRef.current)
    const stopTab = tabCoordinator.start()
    const stopSse = sseBridge.start()

    if (!bootedRef.current) {
      bootedRef.current = true
      void libraryStore.bootstrap().then(() => {
        const prefs = prefsStore.getSnapshot()
        if (prefs.resumeOnStart && audioEngine.getState().queue.length === 0) {
          void audioEngine.restoreFromHost(prefs.autoResume)
        }
      })
    }

    const onVis = () => {
      if (document.visibilityState === 'hidden') audioEngine.flushOnHide()
    }
    const onUnload = () => audioEngine.flushOnHide()
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('beforeunload', onUnload)

    let wasPlaying = audioEngine.getState().playing
    const syncHubFromMusic = () => {
      const st = audioEngine.getState()
      const hub = getDshAudioHub()
      const nowPlaying = st.playing
      const hasTrack = Boolean(st.currentTrack)
      if (nowPlaying && !wasPlaying) {
        hub.activeSource = 'music'
        window.dispatchEvent(new CustomEvent('dsh:audio-claim', { detail: { source: 'music' } }))
      }
      wasPlaying = nowPlaying
      if (hub.musicPlaying !== nowPlaying || hub.musicHasTrack !== hasTrack) {
        hub.musicPlaying = nowPlaying
        hub.musicHasTrack = hasTrack
        notifyDshAudioHub()
      }
    }
    syncHubFromMusic()
    const unsubHub = audioEngine.subscribeState(syncHubFromMusic)

    const onAudioClaim = (ev: Event) => {
      const detail = (ev as CustomEvent<{ source?: string }>).detail
      if (detail?.source && detail.source !== 'music') {
        const hub = getDshAudioHub()
        hub.activeSource = 'ximalaya'
        if (audioEngine.getState().playing) {
          audioEngine.pause()
        }
        notifyDshAudioHub()
      }
    }
    window.addEventListener('dsh:audio-claim', onAudioClaim)

    return () => {
      window.removeEventListener('dsh:audio-claim', onAudioClaim)
      unsubHub()
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('beforeunload', onUnload)
      stopSse()
      stopTab()
    }
  }, [])

  return <audio ref={audioRef} style={{ display: 'none' }} aria-hidden="true" />
}

/**
 * Clean sidebar icon rendered strictly inside DSH's `sidebar.panellist` slot bounds (zero DOM hacks).
 */
export function MusicNavBadge({ size = 18 }: { size?: number }) {
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)
  return (
    <span className="mp-nav-icon-wrap">
      <MusicNoteIcon size={size} />
      {playback.playing ? <span className="mp-nav-dot" aria-label="正在播放" /> : null}
    </span>
  )
}

/**
 * Session Header NowPlaying Pill:
 * - Reads shared `lyricStore` (no duplicate network calls)
 * - Shows active + next lyric line (or track title + artist fallback)
 * - Compact inline Prev / Play-Pause / Next controls
 */
export function HeaderNowPlayingPill() {
  const prefs = useStore(prefsStore)
  const lyrics = useStore(lyricStore)
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)
  const time = useSyncExternalStore(audioEngine.subscribeTime, audioEngine.getTime, audioEngine.getTime)
  const [, setHubTick] = useState(0)

  useEffect(() => {
    const onUpdate = () => setHubTick((n) => n + 1)
    window.addEventListener('dsh:audio-hub-change', onUpdate)
    return () => window.removeEventListener('dsh:audio-hub-change', onUpdate)
  }, [])

  const hub = getDshAudioHub()
  hub.musicPlaying = playback.playing
  hub.musicHasTrack = Boolean(playback.currentTrack)

  if (!prefs.headerLyrics || !playback.currentTrack) return null
  if (resolveHeaderPillOwner(hub) !== 'music') return null
  const track = playback.currentTrack
  const activeIdx = lyricStore.activeLineIndex(time.currentTime)
  const line1 = activeIdx >= 0 ? lyrics.lines[activeIdx]?.text || track.title : track.title
  const line2 =
    activeIdx >= 0
      ? lyrics.lines[activeIdx + 1]?.text || track.artist || '♪'
      : track.artist || 'DSH Music'

  return (
    <div className="mp-header-pill">
      <button
        type="button"
        className="mp-header-pill-main"
        title="点击打开全屏播放舞台"
        onClick={() => navStore.openMusicPanel(true)}
      >
        <CoverArt track={track} size={24} radius="50%" />
        <span className="mp-header-lines">
          <span className="mp-header-line-1">{line1}</span>
          <span className="mp-header-line-2">{line2}</span>
        </span>
      </button>
      <div className="mp-header-controls">
        <button
          type="button"
          className="mp-header-ctrl-btn"
          title="上一首"
          onClick={() => audioEngine.previous()}
        >
          <PrevIcon size={12} />
        </button>
        <button
          type="button"
          className="mp-header-ctrl-btn"
          title={playback.playing ? '暂停' : '播放'}
          onClick={() => audioEngine.toggle()}
        >
          {playback.playing ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
        </button>
        <button
          type="button"
          className="mp-header-ctrl-btn"
          title="下一首"
          onClick={() => audioEngine.next()}
        >
          <NextIcon size={12} />
        </button>
      </div>
    </div>
  )
}

export function ComposerLyrics({ place }: { place: 'above' | 'input-left' }) {
  const prefs = useStore(prefsStore)
  const lyrics = useStore(lyricStore)
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)
  const time = useSyncExternalStore(audioEngine.subscribeTime, audioEngine.getTime, audioEngine.getTime)

  if (!prefs.composerLyrics || prefs.composerLyricPlace !== place || !playback.currentTrack) return null
  const idx = lyricStore.activeLineIndex(time.currentTime)
  const text = idx >= 0 ? lyrics.lines[idx]?.text || playback.currentTrack.title : playback.currentTrack.title

  if (place === 'above') {
    return (
      <div
        className="mp-composer-above"
        role="button"
        tabIndex={0}
        onClick={() => navStore.openMusicPanel(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') navStore.openMusicPanel(true)
        }}
      >
        <span className="mp-ellipsis">♪ {text}</span>
      </div>
    )
  }

  return (
    <button
      type="button"
      className="mp-composer-lyric-chip"
      title={text}
      onClick={() => navStore.openMusicPanel(true)}
    >
      ♪ {text}
    </button>
  )
}

export function ComposerCluster() {
  const prefs = useStore(prefsStore)
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)

  if (!prefs.composerQueueButton && !prefs.composerLyrics) return null

  return (
    <div className="mp-composer-cluster">
      <ComposerLyrics place="input-left" />
      {prefs.composerQueueButton ? (
        <button
          type="button"
          className="mp-icon-btn"
          style={{ width: 28, height: 28 }}
          title={`播放队列 (${playback.queue.length})`}
          onClick={() => navStore.toggleQueueDrawer()}
        >
          <QueueIcon size={15} />
        </button>
      ) : null}
    </div>
  )
}

export function PluginQuickConfig() {
  const { config } = useStore(libraryStore)
  return (
    <div className="mp-plugin-config">
      <div>
        <strong>DSH Sonic Space v2</strong>
        <span style={{ marginLeft: 10, color: 'var(--mp-text-3)' }}>
          {config.roots.length} 个本地目录 · {config.onlineSources.length} 个在线音源
        </span>
      </div>
      <button
        type="button"
        className="mp-btn mp-btn-sm mp-btn-primary"
        onClick={() => {
          navStore.navigate({ view: 'settings' })
          navStore.openMusicPanel(false)
        }}
      >
        打开完整设置
      </button>
    </div>
  )
}
