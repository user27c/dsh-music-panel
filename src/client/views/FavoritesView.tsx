/**
 * Unified Favorites View ("我喜欢"):
 * - Unifies 1-3 heart tracks across Local + KuGou / NetEase / QQ.
 * - Filter bar ALWAYS stays visible even when the filtered result is empty (fixes legacy dead-end trap).
 */

import { useMemo, useState } from 'react'
import type { LikeLevel, TrackSource } from '../../shared/types.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { sourceLabel, t } from '../i18n.ts'
import { libraryStore, useStore } from '../store/stores.ts'
import { HeartIcon, PlayIcon, ShuffleIcon } from '../components/ui/Icons.tsx'
import { Dropdown, EmptyState } from '../components/ui/Primitives.tsx'
import { TrackList } from '../components/track/TrackList.tsx'

type FavSort = 'liked-desc' | 'level-desc' | 'title-asc' | 'plays-desc'

export function FavoritesView() {
  const { likedTracks, likeLevels } = useStore(libraryStore)
  const [sourceFilter, setSourceFilter] = useState<'all' | TrackSource>('all')
  const [levelFilter, setLevelFilter] = useState<0 | LikeLevel>(0)
  const [sort, setSort] = useState<FavSort>('liked-desc')

  const filtered = useMemo(() => {
    const out = likedTracks
      .map((tr) => ({ ...tr, likeLevel: (likeLevels[tr.key] ?? tr.likeLevel ?? 1) as LikeLevel }))
      .filter((tr) => tr.likeLevel > 0)
      .filter((tr) => (sourceFilter === 'all' ? true : tr.source === sourceFilter))
      .filter((tr) => (levelFilter === 0 ? true : tr.likeLevel === levelFilter))

    out.sort((a, b) => {
      if (sort === 'level-desc') return b.likeLevel - a.likeLevel || a.title.localeCompare(b.title, 'zh-CN')
      if (sort === 'title-asc') return a.title.localeCompare(b.title, 'zh-CN')
      if (sort === 'plays-desc') return (b.plays || 0) - (a.plays || 0)
      return (b.addedAt || 0) - (a.addedAt || 0)
    })
    return out
  }, [likedTracks, likeLevels, sourceFilter, levelFilter, sort])

  const hasActiveFilter = sourceFilter !== 'all' || levelFilter !== 0

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title">{t('favorites.title')}</h1>
          <p className="mp-view-subtitle">
            {t('favorites.subtitle')} · 共 {filtered.length} 首
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            disabled={filtered.length === 0}
            onClick={() => void audioEngine.playTracks(filtered, 0)}
          >
            <PlayIcon size={13} />
            {t('player.playAll')}
          </button>
          <button
            type="button"
            className="mp-btn"
            disabled={filtered.length === 0}
            onClick={() => {
              audioEngine.setMode({ order: 'random' })
              void audioEngine.playTracks(filtered, Math.floor(Math.random() * filtered.length))
            }}
          >
            <ShuffleIcon size={13} />
            {t('player.shuffle')}
          </button>
        </div>
      </div>

      {/* Filter & Sort Toolbar (NEVER hidden on empty state) */}
      <div className="mp-toolbar">
        {(['all', 'local', 'kugou', 'netease', 'qq'] as const).map((src) => (
          <button
            key={src}
            type="button"
            className={`mp-chip ${sourceFilter === src ? 'is-active' : ''}`}
            onClick={() => setSourceFilter(src)}
          >
            {src === 'all' ? t('search.all') : sourceLabel(src)}
          </button>
        ))}

        <div style={{ width: 1, height: 18, background: 'var(--mp-border-2)', margin: '0 4px' }} />

        {([0, 1, 2, 3] as const).map((lv) => (
          <button
            key={lv}
            type="button"
            className={`mp-chip is-heart ${levelFilter === lv ? 'is-active' : ''}`}
            onClick={() => setLevelFilter(lv)}
          >
            {lv === 0 ? t('favorites.allHearts') : `${lv} 心`}
          </button>
        ))}

        <div style={{ marginLeft: 'auto' }}>
          <Dropdown
            prefix="排序"
            value={sort}
            onChange={setSort}
            options={[
              { value: 'liked-desc', label: '最近喜欢' },
              { value: 'level-desc', label: '红心等级' },
              { value: 'plays-desc', label: '播放最多' },
              { value: 'title-asc', label: '歌名 A–Z' },
            ]}
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<HeartIcon size={34} />}
          title={t('favorites.empty')}
          description={hasActiveFilter ? '当前红心等级或音源筛选没有结果，可一键重置查看全部收藏。' : '在任意本地或在线歌曲上点击红心即可分级收藏（1心喜欢 / 2心很喜欢 / 3心挚爱）。'}
          action={
            hasActiveFilter ? (
              <button
                type="button"
                className="mp-btn mp-btn-primary"
                onClick={() => {
                  setSourceFilter('all')
                  setLevelFilter(0)
                }}
              >
                {t('favorites.resetFilter')}
              </button>
            ) : null
          }
        />
      ) : (
        <TrackList tracks={filtered} showSource />
      )}
    </div>
  )
}
