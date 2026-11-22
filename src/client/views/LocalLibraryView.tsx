/**
 * Local Music Library View:
 * - Songs / Albums / Artists / Folders drill-down
 * - List / Cover Grid toggle, Sort dropdown, "Missing Metadata" filter chip
 * - Multi-select batch actions (Add to Playlist, Batch 1-Heart, Move to Trash)
 * - Duplicates & Trash modal launcher
 */

import { useMemo, useState } from 'react'
import type { UnifiedTrack } from '../../shared/types.ts'
import { musicApi } from '../api/music-client.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { t } from '../i18n.ts'
import { libraryStore, navStore, prefsStore, useStore } from '../store/stores.ts'
import {
  ChevronLeftIcon,
  FolderIcon,
  GridIcon,
  ListIcon,
  PlayIcon,
  PlaylistIcon,
  RefreshIcon,
  SettingsIcon,
  ShuffleIcon,
  TrashIcon,
} from '../components/ui/Icons.tsx'
import { CoverArt, Dropdown, EmptyState } from '../components/ui/Primitives.tsx'
import { TrackGrid, TrackList } from '../components/track/TrackList.tsx'

type LocalTab = 'songs' | 'albums' | 'artists' | 'folders'
type LocalSort = 'title-asc' | 'artist-asc' | 'mtime-desc' | 'plays-desc'

export function LocalLibraryView() {
  const { localTracks, localLoading, config } = useStore(libraryStore)
  const { viewMode } = useStore(prefsStore)
  const [tab, setTab] = useState<LocalTab>('songs')
  const [sort, setSort] = useState<LocalSort>('title-asc')
  const [missingOnly, setMissingOnly] = useState(false)
  const [drillKey, setDrillKey] = useState<string | null>(null)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())

  const sortedSongs = useMemo(() => {
    let list = localTracks.slice()
    if (missingOnly) {
      list = list.filter((tr) => !tr.artist || !tr.album || !tr.hasCover)
    }
    list.sort((a, b) => {
      if (sort === 'artist-asc') return (a.artist || '').localeCompare(b.artist || '', 'zh-CN')
      if (sort === 'mtime-desc') return (b.mtime || 0) - (a.mtime || 0)
      if (sort === 'plays-desc') return (b.plays || 0) - (a.plays || 0)
      return a.title.localeCompare(b.title, 'zh-CN')
    })
    return list
  }, [localTracks, missingOnly, sort])

  const groups = useMemo(() => {
    if (tab === 'songs') return []
    const map = new Map<string, UnifiedTrack[]>()
    for (const tr of sortedSongs) {
      const k =
        tab === 'albums'
          ? tr.album || '未知专辑'
          : tab === 'artists'
            ? tr.artist || '未知歌手'
            : tr.folder || '/'
      const arr = map.get(k)
      if (arr) arr.push(tr)
      else map.set(k, [tr])
    }
    return [...map.entries()]
      .map(([name, tracks]) => ({ name, tracks, sample: tracks[0]! }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  }, [tab, sortedSongs])

  const activeTracks = useMemo(() => {
    if (tab === 'songs' || !drillKey) return sortedSongs
    return groups.find((g) => g.name === drillKey)?.tracks ?? []
  }, [tab, drillKey, sortedSongs, groups])

  const toggleKey = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const selectedTracks = useMemo(
    () => activeTracks.filter((tr) => selected.has(tr.key)),
    [activeTracks, selected],
  )

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title">
            {drillKey ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="mp-icon-btn"
                  onClick={() => setDrillKey(null)}
                  title="返回"
                >
                  <ChevronLeftIcon size={18} />
                </button>
                {drillKey}
              </span>
            ) : (
              t('local.title')
            )}
          </h1>
          <p className="mp-view-subtitle">
            {config.roots.length > 0 ? `${config.roots.length} 个目录 · 共 ${localTracks.length} 首本地曲目` : '尚未配置本地目录'}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            disabled={activeTracks.length === 0}
            onClick={() => void audioEngine.playTracks(activeTracks, 0)}
          >
            <PlayIcon size={13} />
            {t('player.playAll')}
          </button>
          <button
            type="button"
            className="mp-btn"
            disabled={activeTracks.length === 0}
            onClick={() => {
              audioEngine.setMode({ order: 'random' })
              void audioEngine.playTracks(activeTracks, Math.floor(Math.random() * activeTracks.length))
            }}
          >
            <ShuffleIcon size={13} />
            {t('player.shuffle')}
          </button>
          <button
            type="button"
            className="mp-btn"
            onClick={() => navStore.openModal({ kind: 'duplicates-trash' })}
          >
            <TrashIcon size={13} />
            {t('local.duplicates')}
          </button>
          <button
            type="button"
            className="mp-btn"
            disabled={localLoading}
            onClick={() => void libraryStore.refreshLocal(true)}
          >
            <RefreshIcon size={13} />
            {localLoading ? t('local.scanning') : t('local.rescan')}
          </button>
        </div>
      </div>

      {/* Tabs & Filters */}
      <div className="mp-toolbar">
        {(['songs', 'albums', 'artists', 'folders'] as LocalTab[]).map((tb) => (
          <button
            key={tb}
            type="button"
            className={`mp-chip ${tab === tb ? 'is-active' : ''}`}
            onClick={() => {
              setTab(tb)
              setDrillKey(null)
            }}
          >
            {t(`local.${tb}`)}
          </button>
        ))}

        <button
          type="button"
          className={`mp-chip ${missingOnly ? 'is-active' : ''}`}
          onClick={() => setMissingOnly((v) => !v)}
        >
          {t('local.missingMeta')}
        </button>

        <button
          type="button"
          className={`mp-chip ${selectMode ? 'is-active' : ''}`}
          onClick={() => {
            setSelectMode((v) => !v)
            setSelected(new Set())
          }}
        >
          批量选择
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Dropdown
            prefix="排序"
            value={sort}
            onChange={setSort}
            options={[
              { value: 'title-asc', label: '歌名 A–Z' },
              { value: 'artist-asc', label: '歌手 A–Z' },
              { value: 'mtime-desc', label: '最近添加' },
              { value: 'plays-desc', label: '播放最多' },
            ]}
          />
          {tab === 'songs' || drillKey ? (
            <button
              type="button"
              className="mp-icon-btn"
              title={viewMode === 'list' ? '切换封面墙' : '切换列表'}
              onClick={() => prefsStore.update({ viewMode: viewMode === 'list' ? 'grid' : 'list' })}
            >
              {viewMode === 'list' ? <GridIcon size={15} /> : <ListIcon size={15} />}
            </button>
          ) : null}
        </div>
      </div>

      {/* Batch Action Bar */}
      {selectMode && selectedTracks.length > 0 ? (
        <div
          className="mp-toolbar"
          style={{
            padding: '8px 12px',
            borderRadius: 'var(--mp-r-md)',
            background: 'var(--mp-accent-soft)',
            border: '1px solid var(--mp-accent-border)',
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>已选 {selectedTracks.length} 首</span>
          <button
            type="button"
            className="mp-btn mp-btn-sm"
            onClick={() => navStore.openModal({ kind: 'create-playlist', seedTracks: selectedTracks })}
          >
            <PlaylistIcon size={12} />
            存为新歌单
          </button>
          <button
            type="button"
            className="mp-btn mp-btn-sm mp-btn-danger"
            onClick={() => {
              const paths = selectedTracks.map((tr) => tr.absPath || tr.path).filter(Boolean)
              void musicApi.removeLocalTracks(paths).then(() => {
                libraryStore.toast(`已将 ${paths.length} 首曲目移至回收站`, 'success')
                setSelected(new Set())
                void libraryStore.refreshLocal(false)
              })
            }}
          >
            <TrashIcon size={12} />
            移至回收站
          </button>
          <button
            type="button"
            className="mp-btn mp-btn-sm mp-btn-ghost"
            style={{ marginLeft: 'auto' }}
            onClick={() => setSelected(new Set())}
          >
            取消选择
          </button>
        </div>
      ) : null}

      {/* Content */}
      {localTracks.length === 0 ? (
        <EmptyState
          icon={<FolderIcon size={36} />}
          title={t('local.emptyTitle')}
          description={t('local.emptyDesc')}
          action={
            <button
              type="button"
              className="mp-btn mp-btn-primary"
              onClick={() => navStore.navigate({ view: 'settings' })}
            >
              <SettingsIcon size={14} />
              {t('local.goSettings')}
            </button>
          }
        />
      ) : tab !== 'songs' && !drillKey ? (
        <div className="mp-grid">
          {groups.map((grp) => (
            <div
              key={grp.name}
              className="mp-card"
              role="button"
              tabIndex={0}
              onClick={() => setDrillKey(grp.name)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setDrillKey(grp.name)
              }}
            >
              <div className="mp-card-cover-wrap">
                <CoverArt track={grp.sample} size={180} radius={10} />
                <span
                  className="mp-card-play"
                  onClick={(e) => {
                    e.stopPropagation()
                    void audioEngine.playTracks(grp.tracks, 0)
                  }}
                >
                  <PlayIcon size={15} />
                </span>
              </div>
              <div className="mp-card-title">{grp.name}</div>
              <div className="mp-card-sub">{grp.tracks.length} 首歌曲</div>
            </div>
          ))}
        </div>
      ) : viewMode === 'grid' && !selectMode ? (
        <TrackGrid tracks={activeTracks} />
      ) : (
        <TrackList
          tracks={activeTracks}
          showSource={false}
          selectable={selectMode}
          selectedKeys={selected}
          onToggleSelect={toggleKey}
        />
      )}
    </div>
  )
}
