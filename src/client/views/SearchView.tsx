/**
 * Unified Search View: Searches Local library (including pinyin) + enabled Online providers.
 */

import { useEffect, useMemo, useState } from 'react'
import type { OnlineProvider, TrackSource, UnifiedTrack } from '../../shared/types.ts'
import { musicApi } from '../api/music-client.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { sourceLabel, t } from '../i18n.ts'
import { libraryStore, navStore, useStore } from '../store/stores.ts'
import { PlayIcon, SearchIcon } from '../components/ui/Icons.tsx'
import { EmptyState } from '../components/ui/Primitives.tsx'
import { TrackList } from '../components/track/TrackList.tsx'

export function SearchView({ query }: { query: string }) {
  const { localTracks, config } = useStore(libraryStore)
  const { searchHistory } = useStore(navStore)
  const [tab, setTab] = useState<'all' | TrackSource>('all')
  const [onlineResults, setOnlineResults] = useState<UnifiedTrack[]>([])
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})

  const clean = query.trim()

  const localMatches = useMemo(() => {
    if (!clean) return []
    const needle = clean.toLowerCase()
    return localTracks.filter((tr) => {
      const hay = `${tr.title} ${tr.artist} ${tr.album} ${tr.py ?? ''} ${tr.pyf ?? ''}`.toLowerCase()
      return hay.includes(needle)
    })
  }, [localTracks, clean])

  useEffect(() => {
    if (!clean || config.onlineSources.length === 0) {
      setOnlineResults([])
      setErrors({})
      return
    }
    let cancelled = false
    setLoading(true)
    const src: OnlineProvider | 'all' = tab !== 'all' && tab !== 'local' ? tab : 'all'
    void musicApi
      .searchOnline(clean, src, 30)
      .then((res) => {
        if (cancelled) return
        setOnlineResults(res.tracks || [])
        setErrors(res.errors || {})
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setErrors({ online: err instanceof Error ? err.message : String(err) })
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [clean, tab, config.onlineSources.join(',')])

  const displayed = useMemo(() => {
    if (tab === 'local') return localMatches
    if (tab === 'all') return [...localMatches, ...onlineResults]
    return onlineResults.filter((tr) => tr.source === tab)
  }, [tab, localMatches, onlineResults])

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title">
            {t('search.title')}：{clean || '…'}
          </h1>
          <p className="mp-view-subtitle">
            本地命中 {localMatches.length} 首 · 在线命中 {onlineResults.length} 首
          </p>
        </div>
        {displayed.length > 0 ? (
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            onClick={() => void audioEngine.playTracks(displayed, 0)}
          >
            <PlayIcon size={13} />
            {t('player.playAll')}
          </button>
        ) : null}
      </div>

      {/* Source Tabs */}
      <div className="mp-toolbar">
        <button
          type="button"
          className={`mp-chip ${tab === 'all' ? 'is-active' : ''}`}
          onClick={() => setTab('all')}
        >
          {t('search.all')} ({localMatches.length + onlineResults.length})
        </button>
        <button
          type="button"
          className={`mp-chip ${tab === 'local' ? 'is-active' : ''}`}
          onClick={() => setTab('local')}
        >
          {t('search.local')} ({localMatches.length})
        </button>
        {config.onlineSources.map((src) => (
          <button
            key={src}
            type="button"
            className={`mp-chip ${tab === src ? 'is-active' : ''}`}
            onClick={() => setTab(src)}
          >
            {sourceLabel(src)}
          </button>
        ))}
      </div>

      {Object.keys(errors).length > 0 ? (
        <div style={{ marginBottom: 12, fontSize: 12, color: 'var(--mp-warn)' }}>
          部分音源搜索失败：{Object.entries(errors).map(([k, v]) => `${sourceLabel(k)}(${v})`).join(' · ')}
        </div>
      ) : null}

      {!clean && searchHistory.length > 0 ? (
        <div className="mp-section-block">
          <div className="mp-section-head">
            <h2 className="mp-section-title">{t('search.history')}</h2>
            <button
              type="button"
              className="mp-btn mp-btn-sm mp-btn-ghost"
              onClick={() => navStore.clearSearchHistory()}
            >
              {t('search.clearHistory')}
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {searchHistory.map((item) => (
              <button
                key={item}
                type="button"
                className="mp-chip"
                onClick={() => navStore.submitSearch(item)}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      ) : loading && displayed.length === 0 ? (
        <div className="mp-empty">{t('common.loading')}</div>
      ) : displayed.length === 0 ? (
        <EmptyState icon={<SearchIcon size={32} />} title={t('search.empty')} description="换个关键词，或在设置中启用更多在线音源。" />
      ) : (
        <TrackList tracks={displayed} showSource />
      )}
    </div>
  )
}
