/**
 * Immersive NowPlaying Stage:
 * - 3 stage modes: Split (Cover + Lyrics), Lyrics Focus, Ambient Minimal
 * - Dynamic cover dominant-color ambient wash (`--mp-ambient-1` / `--mp-ambient-2`)
 * - Word-by-word karaoke sweep for KRC/QRC/YRC lyrics + Translation + Romanization
 * - Click-to-seek lyrics, calibration popover (for BOTH local & online), online lyric search (for local)
 * - Focus Timer (15/30/45/60m) + Focus Ducking (25%) + Ask AI button
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { LikeLevel, StageMode } from '../../../shared/types.ts'
import { formatTime } from '../../../shared/track.ts'
import { localCoverUrl, onlineCoverProxyUrl } from '../../api/music-client.ts'
import { audioEngine } from '../../engine/audio-engine.ts'
import { extractAmbientPalette } from '../../engine/color-extractor.ts'
import { t } from '../../i18n.ts'
import { libraryStore, lyricStore, navStore, prefsStore, useStore } from '../../store/stores.ts'
import {
  ChevronDownIcon,
  HeadphonesIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  QueueIcon,
  RepeatIcon,
  SearchIcon,
  ShuffleIcon,
  SlidersIcon,
  SparklesIcon,
  TimerIcon,
} from '../ui/Icons.tsx'
import { CoverArt, HeartRating, SourceBadge } from '../ui/Primitives.tsx'
import { SeekBar } from '../player/FloatingDock.tsx'

export function NowPlayingStage() {
  const { nowPlayingOpen } = useStore(navStore)
  const prefs = useStore(prefsStore)
  const lyrics = useStore(lyricStore)
  const { likeLevels, coverVersion } = useStore(libraryStore)
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)
  const time = useSyncExternalStore(audioEngine.subscribeTime, audioEngine.getTime, audioEngine.getTime)

  const [palette, setPalette] = useState({ primary: '#4d6bfe', secondary: '#6366f1' })
  const [lyricToolsOpen, setLyricToolsOpen] = useState(false)
  const [timerMenuOpen, setTimerMenuOpen] = useState(false)
  const lineRefs = useRef<Array<HTMLDivElement | null>>([])

  const track = playback.currentTrack

  // Extract cover dominant colors for ambient backdrop
  useEffect(() => {
    if (!nowPlayingOpen || !track) return
    const coverSrc = track.coverUrl
      ? onlineCoverProxyUrl(track.coverUrl)
      : track.source === 'local' && track.hasCover && (track.absPath || track.path)
        ? localCoverUrl(track.absPath || track.path, coverVersion)
        : ''
    if (!coverSrc) {
      setPalette({ primary: '#4d6bfe', secondary: '#6366f1' })
      return
    }
    let cancelled = false
    void extractAmbientPalette(coverSrc).then((pal) => {
      if (!cancelled) setPalette(pal)
    })
    return () => {
      cancelled = true
    }
  }, [nowPlayingOpen, track?.key, track?.coverUrl, track?.hasCover, coverVersion])

  // Escape closes stage (unless QueueDrawer or a modal is currently on top)
  useEffect(() => {
    if (!nowPlayingOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const snap = navStore.getSnapshot()
      if (snap.queueDrawerOpen || snap.modal) return
      navStore.openNowPlaying(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [nowPlayingOpen])

  const activeIdx = lyricStore.activeLineIndex(time.currentTime)

  // Smoothly center active lyric line
  useEffect(() => {
    if (!nowPlayingOpen || activeIdx < 0) return
    const node = lineRefs.current[activeIdx]
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [nowPlayingOpen, activeIdx])

  if (!nowPlayingOpen || !track) return null

  const likeLevel = (likeLevels[track.key] ?? track.likeLevel ?? 0) as LikeLevel
  const effectiveSec = time.currentTime + lyrics.offsetMs / 1000
  const stageMode: StageMode = prefs.stageMode || 'split'
  const sleepLeftMin = playback.sleepTimerEndsAt
    ? Math.max(1, Math.ceil((playback.sleepTimerEndsAt - Date.now()) / 60_000))
    : 0

  return (
    <div
      className="mp-stage"
      data-mode={stageMode}
      style={
        {
          '--mp-ambient-1': palette.primary,
          '--mp-ambient-2': palette.secondary,
        } as React.CSSProperties
      }
    >
      <div className="mp-stage-ambient" />

      {/* Top Stage Header */}
      <div className="mp-stage-header">
        <button
          type="button"
          className="mp-btn mp-btn-ghost"
          onClick={() => navStore.openNowPlaying(false)}
          title="收起播放舞台 (Esc)"
        >
          <ChevronDownIcon size={18} />
          <span>收起</span>
        </button>

        <div className="mp-stage-modes" role="tablist" aria-label="舞台模式">
          {(['split', 'lyrics', 'ambient'] as StageMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={stageMode === mode}
              className={`mp-stage-mode-btn ${stageMode === mode ? 'is-active' : ''}`}
              onClick={() => prefsStore.update({ stageMode: mode })}
            >
              {t(`player.mode.${mode}`)}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
          <button
            type="button"
            className="mp-btn mp-btn-sm mp-btn-ghost"
            onClick={() => navStore.askAiAboutTrack(track)}
            title={t('player.askAi')}
          >
            <SparklesIcon size={14} />
            <span>AI 伴听</span>
          </button>

          <button
            type="button"
            className={`mp-icon-btn ${playback.sleepTimerEndsAt ? 'is-active' : ''}`}
            title={sleepLeftMin > 0 ? `定时停止：剩余 ${sleepLeftMin} 分钟` : t('player.sleepTimer')}
            onClick={() => {
              setTimerMenuOpen((v) => !v)
              setLyricToolsOpen(false)
            }}
          >
            <TimerIcon size={16} />
          </button>

          <button
            type="button"
            className={`mp-icon-btn ${lyricToolsOpen ? 'is-active' : ''}`}
            title="歌词校准与显示设置"
            onClick={() => {
              setLyricToolsOpen((v) => !v)
              setTimerMenuOpen(false)
            }}
          >
            <SlidersIcon size={16} />
          </button>

          {/* Timer Popover */}
          {timerMenuOpen ? (
            <div className="mp-dropdown-menu" style={{ right: 40, top: 38, minWidth: 180 }}>
              <div style={{ padding: '4px 10px', fontSize: 11.5, color: 'var(--mp-text-3)' }}>
                {sleepLeftMin > 0 ? `剩余 ${sleepLeftMin} 分钟（淡出暂停）` : '设置专注 / 定时停止'}
              </div>
              {[0, 15, 30, 45, 60].map((m) => (
                <button
                  key={m}
                  type="button"
                  className="mp-dropdown-item"
                  onClick={() => {
                    audioEngine.setSleepTimer(m)
                    libraryStore.toast(m > 0 ? `将在 ${m} 分钟后淡出暂停` : '已取消定时停止', 'info')
                    setTimerMenuOpen(false)
                  }}
                >
                  <span>{m === 0 ? '关闭定时' : `${m} 分钟`}</span>
                </button>
              ))}
            </div>
          ) : null}

          {/* Lyric Calibration & Display Popover */}
          {lyricToolsOpen ? (
            <div className="mp-dropdown-menu" style={{ right: 0, top: 38, minWidth: 256, padding: 12, gap: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 600 }}>歌词时间轴校准</div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <button
                  type="button"
                  className="mp-btn mp-btn-sm"
                  onClick={() => void lyricStore.calibrate(-500)}
                >
                  -0.5s
                </button>
                <span className="mp-num" style={{ fontSize: 12 }}>
                  {(lyrics.offsetMs / 1000).toFixed(1)}s
                </span>
                <button
                  type="button"
                  className="mp-btn mp-btn-sm"
                  onClick={() => void lyricStore.calibrate(500)}
                >
                  +0.5s
                </button>
                <button
                  type="button"
                  className="mp-btn mp-btn-sm mp-btn-ghost"
                  onClick={() => void lyricStore.calibrate(0, true)}
                >
                  归零
                </button>
              </div>
              {track.source === 'local' ? (
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="mp-btn mp-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      void lyricStore
                        .calibrate(lyrics.offsetMs, true, true)
                        .then(() => libraryStore.toast('已写回本地歌词文件', 'success'))
                    }}
                  >
                    写回文件
                  </button>
                  <button
                    type="button"
                    className="mp-btn mp-btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      setLyricToolsOpen(false)
                      navStore.openModal({ kind: 'online-lyrics', track })
                    }}
                  >
                    <SearchIcon size={12} />
                    在线匹配
                  </button>
                </div>
              ) : null}
              <div className="mp-context-sep" />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                <span>逐字卡拉OK高亮</span>
                <input
                  type="checkbox"
                  checked={prefs.wordHighlight}
                  onChange={(e) => prefsStore.update({ wordHighlight: e.target.checked })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                <span>显示翻译</span>
                <input
                  type="checkbox"
                  checked={prefs.showTranslation}
                  onChange={(e) => prefsStore.update({ showTranslation: e.target.checked })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                <span>显示音译</span>
                <input
                  type="checkbox"
                  checked={prefs.showRomanization}
                  onChange={(e) => prefsStore.update({ showRomanization: e.target.checked })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                <span>字号 ({prefs.lyricSize}px)</span>
                <input
                  type="range"
                  min={15}
                  max={34}
                  value={prefs.lyricSize}
                  onChange={(e) => prefsStore.update({ lyricSize: Number(e.target.value) })}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Main Stage Body */}
      <div className="mp-stage-body">
        {stageMode !== 'lyrics' ? (
          <div className="mp-stage-art-col">
            <div
              className={`mp-stage-cover ${prefs.circularCover ? 'is-circular' : ''} ${prefs.vinylRing ? 'is-vinyl' : ''}`}
            >
              <div
                className={prefs.coverSpin && prefs.circularCover ? `mp-spin ${playback.playing ? '' : 'is-paused'}` : ''}
                style={{ width: '100%', height: '100%', borderRadius: 'inherit', overflow: 'hidden' }}
              >
                <CoverArt track={track} size={320} radius="inherit" />
              </div>
            </div>
            <div className="mp-stage-track-meta">
              <h2 className="mp-stage-title mp-ellipsis">{track.title}</h2>
              <p className="mp-stage-artist mp-ellipsis">
                {track.artist || '未知歌手'}
                {track.album ? ` · ${track.album}` : ''}
              </p>
              <div style={{ marginTop: 8, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <SourceBadge source={track.source} />
                {lyrics.wordLevel ? <span className="mp-badge">逐字歌词</span> : null}
                <HeartRating level={likeLevel} onCycle={() => void libraryStore.cycleTrackLike(track)} />
              </div>
            </div>
          </div>
        ) : null}

        {stageMode !== 'ambient' ? (
          <div
            className="mp-lyrics-col mp-scroll"
            style={{ textAlign: prefs.lyricAlign, fontSize: prefs.lyricSize }}
          >
            {lyrics.loading ? (
              <div className="mp-empty">正在加载歌词…</div>
            ) : lyrics.lines.length === 0 ? (
              <div className="mp-empty">
                <div className="mp-empty-title">暂无歌词</div>
                {track.source === 'local' ? (
                  <button
                    type="button"
                    className="mp-btn mp-btn-sm"
                    onClick={() => navStore.openModal({ kind: 'online-lyrics', track })}
                  >
                    <SearchIcon size={13} />
                    在线搜索匹配歌词
                  </button>
                ) : null}
              </div>
            ) : (
              lyrics.lines.map((line, i) => {
                const isActive = i === activeIdx
                const isBlur = prefs.lyricBlur && activeIdx >= 0 && Math.abs(i - activeIdx) >= 2
                const showWords =
                  isActive && prefs.wordHighlight && Array.isArray(line.words) && line.words.length > 0

                return (
                  <div
                    key={`${i}-${line.t}`}
                    ref={(el) => {
                      lineRefs.current[i] = el
                    }}
                    className={`mp-lyric-line ${isActive ? 'is-active' : ''} ${isBlur ? 'is-blurred' : ''}`}
                    style={{ fontWeight: isActive ? Math.min(800, prefs.lyricWeight + 100) : prefs.lyricWeight }}
                    onClick={() => {
                      if (lyrics.timed) audioEngine.seek(Math.max(0, line.t - lyrics.offsetMs / 1000))
                    }}
                  >
                    <div>
                      {showWords
                        ? line.words!.map((w, wi) => {
                            const span = Math.max(0.05, w.end - w.t)
                            const pct =
                              effectiveSec <= w.t
                                ? 0
                                : effectiveSec >= w.end
                                  ? 100
                                  : Math.round(((effectiveSec - w.t) / span) * 100)
                            return (
                              <span
                                key={wi}
                                className="mp-lyric-word"
                                style={{ '--mp-word-pct': `${pct}%` } as React.CSSProperties}
                              >
                                {w.text}
                              </span>
                            )
                          })
                        : line.text}
                    </div>
                    {prefs.showTranslation && line.translation ? (
                      <div
                        className="mp-lyric-trans"
                        style={{ fontSize: `${prefs.translationScale}%` }}
                      >
                        {line.translation}
                      </div>
                    ) : null}
                    {prefs.showRomanization && line.romanization ? (
                      <div className="mp-lyric-roman">{line.romanization}</div>
                    ) : null}
                  </div>
                )
              })
            )}
          </div>
        ) : null}
      </div>

      {/* Stage Footer Controls */}
      <div className="mp-stage-footer">
        <div className="mp-stage-seek-row">
          <span className="mp-dock-time">{formatTime(time.currentTime)}</span>
          <SeekBar
            className="mp-seek-bar"
            currentTime={time.currentTime}
            duration={time.duration}
            onSeek={(sec) => audioEngine.seek(sec)}
          />
          <span className="mp-dock-time">{formatTime(time.duration)}</span>
        </div>

        <div className="mp-stage-controls">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className={`mp-icon-btn ${playback.ducked ? 'is-active' : ''}`}
              title={t('player.ducking')}
              onClick={() => audioEngine.toggleDucking()}
            >
              <HeadphonesIcon size={17} />
            </button>
            <HeartRating level={likeLevel} onCycle={() => void libraryStore.cycleTrackLike(track)} />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className={`mp-icon-btn ${playback.order === 'random' ? 'is-active' : ''}`}
              onClick={() => audioEngine.toggleOrder()}
            >
              <ShuffleIcon size={17} />
            </button>
            <button type="button" className="mp-icon-btn" onClick={() => audioEngine.previous()}>
              <PrevIcon size={20} />
            </button>
            <button
              type="button"
              className="mp-play-circle is-lg"
              aria-label={playback.playing ? '暂停' : '播放'}
              onClick={() => audioEngine.toggle()}
            >
              {playback.playing ? <PauseIcon size={22} /> : <PlayIcon size={22} />}
            </button>
            <button type="button" className="mp-icon-btn" onClick={() => audioEngine.next()}>
              <NextIcon size={20} />
            </button>
            <button
              type="button"
              className={`mp-icon-btn ${playback.loop !== 'none' ? 'is-active' : ''}`}
              onClick={() => audioEngine.cycleLoop()}
            >
              <RepeatIcon size={17} one={playback.loop === 'one'} />
            </button>
          </div>

          <button
            type="button"
            className="mp-btn mp-btn-sm mp-btn-ghost"
            onClick={() => navStore.toggleQueueDrawer()}
          >
            <QueueIcon size={16} />
            <span>{playback.queue.length}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
