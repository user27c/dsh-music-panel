/**
 * Floating Glass Playback Dock:
 * - Hover-expanding SeekBar with time-preview tooltip
 * - Live mini spectrum (canvas)
 * - Unified 3-Heart rating for both local & online tracks
 * - Volume slider + wheel adjust + Focus Ducking (25%) toggle
 * - Sleep / Focus Timer countdown pill & Queue drawer trigger
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { LikeLevel } from '../../../shared/types.ts'
import { formatTime } from '../../../shared/track.ts'
import { audioEngine } from '../../engine/audio-engine.ts'
import { t } from '../../i18n.ts'
import { libraryStore, navStore, useStore } from '../../store/stores.ts'
import {
  HeadphonesIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  QueueIcon,
  RepeatIcon,
  ShuffleIcon,
  VolumeIcon,
} from '../ui/Icons.tsx'
import { CoverArt, HeartRating, SourceBadge } from '../ui/Primitives.tsx'

export function SeekBar({
  className = 'mp-dock-seek-top',
  currentTime,
  duration,
  onSeek,
}: {
  className?: string
  currentTime: number
  duration: number
  onSeek: (sec: number) => void
}) {
  const barRef = useRef<HTMLDivElement>(null)
  const [hoverRatio, setHoverRatio] = useState<number | null>(null)
  const pct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0

  const ratioFromClientX = (clientX: number): number => {
    const rect = barRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return 0
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
  }

  return (
    <div
      ref={barRef}
      className={className}
      role="slider"
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(currentTime)}
      tabIndex={0}
      onMouseMove={(e) => setHoverRatio(ratioFromClientX(e.clientX))}
      onMouseLeave={() => setHoverRatio(null)}
      onClick={(e) => {
        if (duration <= 0) return
        onSeek(ratioFromClientX(e.clientX) * duration)
      }}
    >
      <div className="mp-seek-track">
        <div className="mp-seek-fill" style={{ width: `${pct}%` }} />
        <div className="mp-seek-thumb" style={{ left: `${pct}%` }} />
      </div>
      {hoverRatio !== null && duration > 0 ? (
        <div className="mp-seek-tooltip" style={{ left: `${hoverRatio * 100}%` }}>
          {formatTime(hoverRatio * duration)}
        </div>
      ) : null}
    </div>
  )
}

function MiniSpectrum({ playing }: { playing: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const draw = () => {
      const canvas = canvasRef.current
      if (canvas) {
        const ctx = canvas.getContext('2d')
        if (ctx) {
          const levels = audioEngine.getSpectrumLevels(8)
          ctx.clearRect(0, 0, canvas.width, canvas.height)
          ctx.fillStyle = getComputedStyle(canvas).color || '#4d6bfe'
          const w = 2.5
          const gap = 2
          levels.forEach((lv, i) => {
            const h = Math.max(2, lv * canvas.height)
            ctx.fillRect(i * (w + gap), canvas.height - h, w, h)
          })
        }
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  if (!playing) return null
  return (
    <canvas
      ref={canvasRef}
      width={36}
      height={16}
      style={{ color: 'var(--mp-accent)', flexShrink: 0 }}
      aria-hidden="true"
    />
  )
}

export function FloatingDock() {
  const { nowPlayingOpen } = useStore(navStore)
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)
  const time = useSyncExternalStore(audioEngine.subscribeTime, audioEngine.getTime, audioEngine.getTime)
  const { likeLevels } = useStore(libraryStore)
  if (nowPlayingOpen) return null
  const track = playback.currentTrack
  const likeLevel = track ? ((likeLevels[track.key] ?? track.likeLevel ?? 0) as LikeLevel) : 0

  return (
    <div className="mp-dock-wrap">
      <div className="mp-dock">
        <SeekBar
          className="mp-dock-seek-top"
          currentTime={time.currentTime}
          duration={time.duration}
          onSeek={(sec) => audioEngine.seek(sec)}
        />

        {/* Left: Track Info -> Click opens Immersive NowPlaying Stage */}
        <div className="mp-dock-left">
          <button
            type="button"
            className="mp-dock-track-btn"
            onClick={() => {
              if (track) navStore.openNowPlaying(true)
            }}
            title={track ? '打开全屏播放舞台' : ''}
          >
            <CoverArt track={track} size={46} radius={10} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="mp-track-title" style={{ fontSize: 13.5 }}>
                  {track ? track.title : t('player.noTrack')}
                </span>
                {track ? <SourceBadge source={track.source} /> : null}
              </div>
              <div className="mp-track-sub" style={{ fontSize: 12 }}>
                {track ? track.artist || '未知歌手' : '从发现页或本地库选择歌曲'}
              </div>
            </div>
          </button>

          {track ? (
            <HeartRating
              compact
              level={likeLevel}
              onCycle={() => void libraryStore.cycleTrackLike(track)}
            />
          ) : null}
        </div>

        {/* Center: Primary Transport Controls */}
        <div className="mp-dock-center">
          <button
            type="button"
            className={`mp-icon-btn ${playback.order === 'random' ? 'is-active' : ''}`}
            title={playback.order === 'random' ? '随机播放：开' : '顺序播放'}
            onClick={() => audioEngine.toggleOrder()}
          >
            <ShuffleIcon size={15} />
          </button>
          <button
            type="button"
            className="mp-icon-btn"
            title="上一首"
            onClick={() => audioEngine.previous()}
          >
            <PrevIcon size={16} />
          </button>
          <button
            type="button"
            className="mp-play-circle"
            title={playback.playing ? '暂停' : '播放'}
            aria-label={playback.playing ? '暂停' : '播放'}
            onClick={() => audioEngine.toggle()}
          >
            {playback.playing ? <PauseIcon size={17} /> : <PlayIcon size={17} />}
          </button>
          <button
            type="button"
            className="mp-icon-btn"
            title="下一首"
            onClick={() => audioEngine.next()}
          >
            <NextIcon size={16} />
          </button>
          <button
            type="button"
            className={`mp-icon-btn ${playback.loop !== 'none' ? 'is-active' : ''}`}
            title={playback.loop === 'one' ? '单曲循环' : playback.loop === 'all' ? '列表循环' : '播完即停'}
            onClick={() => audioEngine.cycleLoop()}
          >
            <RepeatIcon size={15} one={playback.loop === 'one'} />
          </button>
        </div>

        {/* Right: Time, Spectrum, Focus Ducking, Volume & Queue */}
        <div className="mp-dock-right">
          <MiniSpectrum playing={playback.playing} />
          <span className="mp-dock-time">
            {formatTime(time.currentTime)} / {formatTime(time.duration)}
          </span>
          <button
            type="button"
            className={`mp-icon-btn ${playback.ducked ? 'is-active' : ''}`}
            title={`${t('player.ducking')}（音量柔和降至 25%）`}
            onClick={() => audioEngine.toggleDucking()}
          >
            <HeadphonesIcon size={15} />
          </button>
          <div
            className="mp-vol-wrap"
            onWheel={(e) => {
              e.preventDefault()
              const delta = e.deltaY < 0 ? 0.05 : -0.05
              audioEngine.setVolume(playback.volume + delta)
            }}
          >
            <button
              type="button"
              className="mp-icon-btn"
              title={playback.muted ? '取消静音' : '静音'}
              onClick={() => audioEngine.toggleMute()}
            >
              <VolumeIcon size={15} muted={playback.muted || playback.volume === 0} low={playback.volume < 0.45} />
            </button>
            <input
              type="range"
              className="mp-vol-slider"
              min={0}
              max={1}
              step={0.01}
              value={playback.muted ? 0 : playback.volume}
              aria-label="音量"
              onChange={(e) => audioEngine.setVolume(Number(e.target.value))}
            />
          </div>
          <button
            type="button"
            className="mp-icon-btn"
            title={`${t('player.queue')} (${playback.queue.length})`}
            onClick={() => navStore.toggleQueueDrawer()}
          >
            <QueueIcon size={16} />
          </button>
        </div>
      </div>
    </div>
  )
}
