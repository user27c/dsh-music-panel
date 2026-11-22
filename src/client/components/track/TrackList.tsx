/**
 * Unified TrackList (windowed for large libraries), TrackGrid (cover wall), and TrackContextMenu.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { LikeLevel, UnifiedTrack } from '../../../shared/types.ts'
import { formatTime } from '../../../shared/track.ts'
import { musicApi } from '../../api/music-client.ts'
import { audioEngine } from '../../engine/audio-engine.ts'
import { t } from '../../i18n.ts'
import { libraryStore, navStore, prefsStore, useStore } from '../../store/stores.ts'
import {
  EditIcon,
  FolderIcon,
  HeartIcon,
  MoreIcon,
  PlayIcon,
  PlaylistIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from '../ui/Icons.tsx'
import { CoverArt, Equalizer, HeartRating, QualityBadge, SourceBadge } from '../ui/Primitives.tsx'

export interface TrackContextState {
  track: UnifiedTrack
  x: number
  y: number
}

export function TrackContextMenu({
  menu,
  onClose,
  onRemoveFromPlaylist,
}: {
  menu: TrackContextState | null
  onClose: () => void
  onRemoveFromPlaylist?: (track: UnifiedTrack) => void
}) {
  const { userPlaylists } = useStore(libraryStore)
  const [playlistSub, setPlaylistSub] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menu) return
    setPlaylistSub(false)
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu, onClose])

  if (!menu) return null
  const { track } = menu
  const left = Math.min(menu.x, (typeof window !== 'undefined' ? window.innerWidth : 1024) - 224)
  const top = Math.min(menu.y, (typeof window !== 'undefined' ? window.innerHeight : 768) - 340)

  const setLevel = (lv: LikeLevel) => {
    void libraryStore.setTrackLike(track, lv)
    onClose()
  }

  return (
    <div
      ref={ref}
      className="mp-context-menu"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
      role="menu"
    >
      <button
        type="button"
        className="mp-dropdown-item"
        onClick={() => {
          audioEngine.insertNext([track])
          libraryStore.toast(`「${track.title}」将作为下一首播放`, 'success')
          onClose()
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <PlayIcon size={13} />
          {t('player.playNext')}
        </span>
      </button>
      <button
        type="button"
        className="mp-dropdown-item"
        onClick={() => {
          audioEngine.enqueue([track])
          libraryStore.toast(`已加入播放队列`, 'info')
          onClose()
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <PlusIcon size={13} />
          {t('player.enqueue')}
        </span>
      </button>

      <div className="mp-context-sep" />

      <div style={{ padding: '4px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 11.5, color: 'var(--mp-text-3)' }}>红心分级</span>
        <div style={{ display: 'inline-flex', gap: 4 }}>
          {([0, 1, 2, 3] as LikeLevel[]).map((lv) => (
            <button
              key={lv}
              type="button"
              className="mp-chip"
              style={{ height: 22, padding: '0 7px', fontSize: 11 }}
              onClick={() => setLevel(lv)}
            >
              {lv === 0 ? '无' : `${lv}心`}
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        className="mp-dropdown-item"
        onClick={() => setPlaylistSub((v) => !v)}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <PlaylistIcon size={13} />
          {t('player.addToPlaylist')}
        </span>
        <span style={{ fontSize: 11, color: 'var(--mp-text-3)' }}>{playlistSub ? '▾' : '▸'}</span>
      </button>

      {playlistSub ? (
        <div style={{ paddingLeft: 10, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {userPlaylists.map((pl) => (
            <button
              key={pl.id}
              type="button"
              className="mp-dropdown-item"
              onClick={() => {
                void libraryStore.addTracksToUserPlaylist(pl.id, [track])
                onClose()
              }}
            >
              <span className="mp-ellipsis">{pl.name}</span>
              <span style={{ fontSize: 11, color: 'var(--mp-text-3)' }}>{pl.trackCount}</span>
            </button>
          ))}
          <button
            type="button"
            className="mp-dropdown-item"
            style={{ color: 'var(--mp-accent)' }}
            onClick={() => {
              navStore.openModal({ kind: 'create-playlist', seedTracks: [track] })
              onClose()
            }}
          >
            + {t('nav.newPlaylist')}
          </button>
        </div>
      ) : null}

      {onRemoveFromPlaylist ? (
        <button
          type="button"
          className="mp-dropdown-item"
          style={{ color: 'var(--mp-danger)' }}
          onClick={() => {
            onRemoveFromPlaylist(track)
            onClose()
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <TrashIcon size={13} />
            从当前歌单移除
          </span>
        </button>
      ) : null}

      <div className="mp-context-sep" />

      <button
        type="button"
        className="mp-dropdown-item"
        onClick={() => {
          navStore.askAiAboutTrack(track)
          onClose()
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <SparklesIcon size={13} />
          {t('player.askAi')}
        </span>
      </button>

      <button
        type="button"
        className="mp-dropdown-item"
        onClick={() => {
          void navigator.clipboard?.writeText(`${track.title} - ${track.artist}`)
          libraryStore.toast('已复制曲名与歌手', 'info')
          onClose()
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <HeartIcon size={13} />
          {t('player.copyTitle')}
        </span>
      </button>

      {track.source === 'local' ? (
        <>
          <div className="mp-context-sep" />
          <button
            type="button"
            className="mp-dropdown-item"
            onClick={() => {
              navStore.openModal({ kind: 'tag-editor', track })
              onClose()
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <EditIcon size={13} />
              {t('player.editTags')}
            </span>
          </button>
          <button
            type="button"
            className="mp-dropdown-item"
            onClick={() => {
              void musicApi
                .revealLocal(track.absPath || track.path)
                .catch((err) => libraryStore.toast(err instanceof Error ? err.message : '打开失败', 'error'))
              onClose()
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <FolderIcon size={13} />
              {t('player.reveal')}
            </span>
          </button>
          <button
            type="button"
            className="mp-dropdown-item"
            style={{ color: 'var(--mp-danger)' }}
            onClick={() => {
              const target = track.absPath || track.path
              if (!target) return
              void musicApi
                .removeLocalTracks([target])
                .then(() => {
                  libraryStore.toast('已移入本地回收站，可在回收站中恢复', 'success')
                  void libraryStore.refreshLocal(false)
                })
                .catch((err) => libraryStore.toast(err instanceof Error ? err.message : '移入回收站失败', 'error'))
              onClose()
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <TrashIcon size={13} />
              {t('player.removeTrash')}
            </span>
          </button>
        </>
      ) : null}
    </div>
  )
}

const WINDOW_OVERSCAN = 12
const VIRTUAL_THRESHOLD = 140

export function TrackList({
  tracks,
  showSource = true,
  selectable = false,
  selectedKeys,
  onToggleSelect,
  onPlayTrack,
  onRemoveFromPlaylist,
}: {
  tracks: UnifiedTrack[]
  showSource?: boolean
  selectable?: boolean
  selectedKeys?: Set<string>
  onToggleSelect?: (key: string) => void
  onPlayTrack?: (track: UnifiedTrack, index: number) => void
  onRemoveFromPlaylist?: (track: UnifiedTrack) => void
}) {
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)
  const { likeLevels } = useStore(libraryStore)
  const { density } = useStore(prefsStore)
  const [menu, setMenu] = useState<TrackContextState | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>({ start: 0, end: 100 })

  const rowH = density === 'comfortable' ? 64 : 56
  const useVirtual = tracks.length > VIRTUAL_THRESHOLD

  useEffect(() => {
    if (!useVirtual) return
    const el = listRef.current
    const scroller = el?.closest('.mp-viewport') as HTMLElement | null
    if (!el || !scroller) {
      setWindowRange({ start: 0, end: Math.min(tracks.length, 120) })
      return
    }
    const recompute = () => {
      const listTop = el.offsetTop
      const scrollTop = Math.max(0, scroller.scrollTop - listTop)
      const viewH = scroller.clientHeight || 720
      const start = Math.max(0, Math.floor(scrollTop / rowH) - WINDOW_OVERSCAN)
      const end = Math.min(tracks.length, Math.ceil((scrollTop + viewH) / rowH) + WINDOW_OVERSCAN)
      setWindowRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
    }
    recompute()
    scroller.addEventListener('scroll', recompute, { passive: true })
    window.addEventListener('resize', recompute)
    return () => {
      scroller.removeEventListener('scroll', recompute)
      window.removeEventListener('resize', recompute)
    }
  }, [useVirtual, tracks.length, rowH])

  const slice = useMemo(() => {
    if (!useVirtual) return { items: tracks, start: 0, padTop: 0, padBottom: 0 }
    const start = Math.min(windowRange.start, tracks.length)
    const end = Math.min(Math.max(windowRange.end, start + 30), tracks.length)
    return {
      items: tracks.slice(start, end),
      start,
      padTop: start * rowH,
      padBottom: Math.max(0, (tracks.length - end) * rowH),
    }
  }, [tracks, useVirtual, windowRange, rowH])

  const playAt = (track: UnifiedTrack, idx: number) => {
    if (onPlayTrack) onPlayTrack(track, idx)
    else void audioEngine.playTracks(tracks, idx)
  }

  return (
    <div ref={listRef} className="mp-track-list" style={{ paddingTop: slice.padTop, paddingBottom: slice.padBottom }}>
      {slice.items.map((track, offset) => {
        const idx = slice.start + offset
        const isCurrent = playback.currentTrack?.key === track.key
        const isSelected = Boolean(selectedKeys?.has(track.key))
        const likeLevel = (likeLevels[track.key] ?? track.likeLevel ?? 0) as LikeLevel

        return (
          <div
            key={`${track.key}-${idx}`}
            className={`mp-track-row ${isCurrent ? 'is-playing' : ''} ${isSelected ? 'is-selected' : ''}`}
            onDoubleClick={() => playAt(track, idx)}
            onClick={() => {
              if (selectable && onToggleSelect) onToggleSelect(track.key)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenu({ track, x: e.clientX, y: e.clientY })
            }}
          >
            <div className="mp-track-idx">
              {selectable ? (
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => onToggleSelect?.(track.key)}
                  onClick={(e) => e.stopPropagation()}
                  aria-label={`选择 ${track.title}`}
                />
              ) : isCurrent ? (
                <Equalizer paused={!playback.playing} />
              ) : (
                <button
                  type="button"
                  className="mp-icon-btn"
                  style={{ width: 26, height: 26 }}
                  title="播放"
                  onClick={(e) => {
                    e.stopPropagation()
                    playAt(track, idx)
                  }}
                >
                  <span style={{ fontSize: 12 }}>{idx + 1}</span>
                </button>
              )}
            </div>

            <button
              type="button"
              style={{ display: 'inline-flex' }}
              onClick={(e) => {
                e.stopPropagation()
                playAt(track, idx)
              }}
              aria-label={`播放 ${track.title}`}
            >
              <CoverArt track={track} size={40} />
            </button>

            <div className="mp-track-meta">
              <div className="mp-track-title-row">
                <span className="mp-track-title">{track.title}</span>
                {showSource ? <SourceBadge source={track.source} /> : null}
                <QualityBadge track={track} />
              </div>
              <div className="mp-track-sub">{track.artist || '未知歌手'}</div>
            </div>

            <div className="mp-track-album">{track.album || '—'}</div>

            <HeartRating
              level={likeLevel}
              onCycle={() => void libraryStore.cycleTrackLike(track)}
            />

            <div className="mp-track-dur">{track.durationSec > 0 ? formatTime(track.durationSec) : '--:--'}</div>

            <div className="mp-track-actions">
              <button
                type="button"
                className="mp-icon-btn"
                title={t('player.playNext')}
                onClick={(e) => {
                  e.stopPropagation()
                  audioEngine.insertNext([track])
                  libraryStore.toast(`「${track.title}」将作为下一首播放`, 'success')
                }}
              >
                <PlusIcon size={14} />
              </button>
              <button
                type="button"
                className="mp-icon-btn"
                title="更多操作"
                onClick={(e) => {
                  e.stopPropagation()
                  const rect = e.currentTarget.getBoundingClientRect()
                  setMenu({ track, x: rect.left - 160, y: rect.bottom + 4 })
                }}
              >
                <MoreIcon size={15} />
              </button>
            </div>
          </div>
        )
      })}

      <TrackContextMenu
        menu={menu}
        onClose={() => setMenu(null)}
        onRemoveFromPlaylist={onRemoveFromPlaylist}
      />
    </div>
  )
}

export function TrackGrid({
  tracks,
  onPlayTrack,
}: {
  tracks: UnifiedTrack[]
  onPlayTrack?: (track: UnifiedTrack, index: number) => void
}) {
  return (
    <div className="mp-grid">
      {tracks.slice(0, 240).map((track, idx) => (
        <div
          key={`${track.key}-${idx}`}
          className="mp-card"
          role="button"
          tabIndex={0}
          onClick={() => (onPlayTrack ? onPlayTrack(track, idx) : void audioEngine.playTracks(tracks, idx))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (onPlayTrack) onPlayTrack(track, idx)
              else void audioEngine.playTracks(tracks, idx)
            }
          }}
        >
          <div className="mp-card-cover-wrap">
            <CoverArt track={track} size={180} radius={10} />
            <span className="mp-card-play" aria-hidden="true">
              <PlayIcon size={15} />
            </span>
          </div>
          <div className="mp-card-title">{track.title}</div>
          <div className="mp-card-sub">{track.artist || '未知歌手'}</div>
        </div>
      ))}
    </div>
  )
}
