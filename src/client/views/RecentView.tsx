/**
 * Unified Recently Played View: Local + Online unified play history & Cloud Provider history tab.
 */

import { useEffect, useState } from 'react'
import type { OnlineProvider, UnifiedTrack } from '../../shared/types.ts'
import { musicApi } from '../api/music-client.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { sourceLabel, t } from '../i18n.ts'
import { libraryStore, useStore, viewCache } from '../store/stores.ts'
import { ClockIcon, PlayIcon, TrashIcon } from '../components/ui/Icons.tsx'
import { EmptyState } from '../components/ui/Primitives.tsx'
import { TrackList } from '../components/track/TrackList.tsx'

export function RecentView() {
  const { config, providers } = useStore(libraryStore)
  const [tab, setTab] = useState<'unified' | OnlineProvider>('unified')
  const [tracks, setTracks] = useState<UnifiedTrack[]>(() => viewCache.recentTab.get('unified')?.tracks ?? [])
  const [loading, setLoading] = useState(() => !viewCache.recentTab.has('unified'))

  const load = async (target: 'unified' | OnlineProvider) => {
    const hit = viewCache.recentTab.get(target)
    if (hit) {
      setTracks(hit.tracks)
      setLoading(false)
    } else {
      setLoading(true)
    }
    try {
      const list =
        target === 'unified'
          ? (await musicApi.getHistory('all', 150)).tracks || []
          : (await musicApi.discover(target, 'history')).tracks || []
      viewCache.recentTab.set(target, { tracks: list, fetchedAt: Date.now() })
      setTracks(list)
    } catch {
      if (!hit) setTracks([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(tab)
  }, [tab])

  const loggedProviders = config.onlineSources.filter((p) => providers[p]?.loggedIn)

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title">{t('recent.title')}</h1>
          <p className="mp-view-subtitle">本地与在线统一播放足迹 · 共 {tracks.length} 首</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {tracks.length > 0 ? (
            <button
              type="button"
              className="mp-btn mp-btn-primary"
              onClick={() => void audioEngine.playTracks(tracks, 0)}
            >
              <PlayIcon size={13} />
              {t('player.playAll')}
            </button>
          ) : null}
          {tab === 'unified' && tracks.length > 0 ? (
            <button
              type="button"
              className="mp-btn mp-btn-ghost"
              onClick={() => {
                void musicApi.clearHistory().then(() => {
                  setTracks([])
                  libraryStore.toast('已清空播放记录', 'info')
                })
              }}
            >
              <TrashIcon size={13} />
              {t('recent.clear')}
            </button>
          ) : null}
        </div>
      </div>

      <div className="mp-toolbar">
        <button
          type="button"
          className={`mp-chip ${tab === 'unified' ? 'is-active' : ''}`}
          onClick={() => setTab('unified')}
        >
          {t('recent.localUnified')}
        </button>
        {loggedProviders.map((p) => (
          <button
            key={p}
            type="button"
            className={`mp-chip ${tab === p ? 'is-active' : ''}`}
            onClick={() => setTab(p)}
          >
            {sourceLabel(p)} {t('recent.cloudHistory')}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="mp-empty">{t('common.loading')}</div>
      ) : tracks.length === 0 ? (
        <EmptyState icon={<ClockIcon size={34} />} title={t('recent.empty')} />
      ) : (
        <TrackList tracks={tracks} showSource={tab === 'unified'} />
      )}
    </div>
  )
}
