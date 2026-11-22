/**
 * Docked Right Queue Drawer (mounted inside `shell.overlay` so it works seamlessly
 * from both the main MusicPanel, NowPlayingStage, and any DSH Chat screen).
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import { formatTime } from '../../../shared/track.ts'
import { audioEngine } from '../../engine/audio-engine.ts'
import { t } from '../../i18n.ts'
import { navStore, useStore } from '../../store/stores.ts'
import { CloseIcon, PlaylistIcon, TrashIcon } from '../ui/Icons.tsx'
import { CoverArt, EmptyState, Equalizer, SourceBadge } from '../ui/Primitives.tsx'

export function QueueDrawer() {
  const { queueDrawerOpen } = useStore(navStore)
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [overIdx, setOverIdx] = useState<number | null>(null)

  useEffect(() => {
    if (!queueDrawerOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        navStore.toggleQueueDrawer(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [queueDrawerOpen])

  if (!queueDrawerOpen) return null

  return (
    <div className="mp-overlay">
      <div className="mp-drawer-backdrop" onClick={() => navStore.toggleQueueDrawer(false)} />
      <aside className="mp-drawer" aria-label={t('player.queue')}>
        <div className="mp-drawer-head">
          <div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>
              {t('player.queue')}
              <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--mp-text-3)', fontWeight: 500 }}>
                {playback.queue.length} 首
              </span>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {playback.queue.length > 0 ? (
              <>
                <button
                  type="button"
                  className="mp-btn mp-btn-sm mp-btn-ghost"
                  title={t('player.saveAsPlaylist')}
                  onClick={() => navStore.openModal({ kind: 'create-playlist', seedTracks: playback.queue })}
                >
                  <PlaylistIcon size={13} />
                  <span>{t('player.saveAsPlaylist')}</span>
                </button>
                <button
                  type="button"
                  className="mp-icon-btn"
                  title={t('player.clearQueue')}
                  onClick={() => audioEngine.clearQueue()}
                >
                  <TrashIcon size={15} />
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="mp-icon-btn"
              title={t('common.close')}
              onClick={() => navStore.toggleQueueDrawer(false)}
            >
              <CloseIcon size={16} />
            </button>
          </div>
        </div>

        <div className="mp-drawer-list mp-scroll">
          {playback.queue.length === 0 ? (
            <EmptyState title="播放队列为空" description="双击任意歌曲或点击「播放全部」即可开始听歌。" />
          ) : (
            playback.queue.map((track, idx) => {
              const isCurrent = idx === playback.index
              return (
                <div
                  key={`${track.key}-${idx}`}
                  draggable
                  onDragStart={() => setDragIdx(idx)}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setOverIdx(idx)
                  }}
                  onDragLeave={() => {
                    if (overIdx === idx) setOverIdx(null)
                  }}
                  onDrop={() => {
                    if (dragIdx !== null && dragIdx !== idx) {
                      audioEngine.reorderQueue(dragIdx, idx)
                    }
                    setDragIdx(null)
                    setOverIdx(null)
                  }}
                  onDragEnd={() => {
                    setDragIdx(null)
                    setOverIdx(null)
                  }}
                  className={`mp-queue-row ${isCurrent ? 'is-playing' : ''} ${overIdx === idx ? 'is-drag-over' : ''}`}
                  onClick={() => void audioEngine.playIndex(idx)}
                >
                  <CoverArt track={track} size={36} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      {isCurrent ? <Equalizer paused={!playback.playing} /> : null}
                      <span className="mp-track-title" style={{ fontSize: 13 }}>
                        {track.title}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                      <SourceBadge source={track.source} />
                      <span className="mp-track-sub">{track.artist || '未知歌手'}</span>
                    </div>
                  </div>
                  <span className="mp-track-dur">{track.durationSec > 0 ? formatTime(track.durationSec) : ''}</span>
                  <button
                    type="button"
                    className="mp-icon-btn"
                    style={{ width: 26, height: 26 }}
                    title="移除"
                    onClick={(e) => {
                      e.stopPropagation()
                      audioEngine.removeFromQueue(idx)
                    }}
                  >
                    <CloseIcon size={13} />
                  </button>
                </div>
              )
            })
          )}
        </div>
      </aside>
    </div>
  )
}
