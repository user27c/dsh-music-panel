/**
 * Playlist Views:
 * - `UserPlaylistView`: Hybrid playlists mixing Local + Online tracks (inline rename, delete, remove track).
 * - `CloudPlaylistView`: Online cloud playlists with sorting, 3-heart filter, play all & shuffle.
 * - `TopListView`: Chart detail view.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { LikeLevel, OnlineProvider, TopListSummary, UnifiedTrack, UserPlaylist } from '../../shared/types.ts'
import { MusicApiError, musicApi } from '../api/music-client.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { sourceLabel, t } from '../i18n.ts'
import { libraryStore, navStore, useStore, viewCache } from '../store/stores.ts'
import { ChevronLeftIcon, EditIcon, PlayIcon, PlaylistIcon, RefreshIcon, ShuffleIcon, TrashIcon } from '../components/ui/Icons.tsx'
import { Dropdown, EmptyState } from '../components/ui/Primitives.tsx'
import { TrackList } from '../components/track/TrackList.tsx'

export function UserPlaylistView({ id }: { id: string }) {
  const [playlist, setPlaylist] = useState<UserPlaylist | null>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [nameInput, setNameInput] = useState('')

  const load = async () => {
    setLoading(true)
    try {
      const res = await musicApi.getPlaylist(id)
      setPlaylist(res.playlist)
      setNameInput(res.playlist.name)
    } catch {
      setPlaylist(null)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [id])

  if (loading) return <div className="mp-empty">{t('common.loading')}</div>
  if (!playlist) return <EmptyState icon={<PlaylistIcon size={34} />} title="歌单不存在" />

  const tracks = playlist.tracks || []

  const saveRename = async () => {
    const clean = nameInput.trim()
    if (!clean) return
    const res = await musicApi.updatePlaylist(playlist.id, { name: clean })
    setPlaylist(res.playlist)
    setEditing(false)
    void libraryStore.refreshPlaylists()
  }

  return (
    <div>
      <div className="mp-view-header">
        <div>
          {editing ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                className="mp-input"
                style={{ width: 240 }}
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void saveRename()
                  if (e.key === 'Escape') setEditing(false)
                }}
                autoFocus
              />
              <button type="button" className="mp-btn mp-btn-primary mp-btn-sm" onClick={() => void saveRename()}>
                {t('common.save')}
              </button>
              <button type="button" className="mp-btn mp-btn-ghost mp-btn-sm" onClick={() => setEditing(false)}>
                {t('common.cancel')}
              </button>
            </div>
          ) : (
            <h1 className="mp-view-title">{playlist.name}</h1>
          )}
          <p className="mp-view-subtitle">
            混合歌单（支持本地 + 在线） · 共 {tracks.length} 首
            {playlist.description ? ` · ${playlist.description}` : ''}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            disabled={tracks.length === 0}
            onClick={() => void audioEngine.playTracks(tracks, 0)}
          >
            <PlayIcon size={13} />
            {t('player.playAll')}
          </button>
          <button
            type="button"
            className="mp-btn"
            disabled={tracks.length === 0}
            onClick={() => {
              audioEngine.setMode({ order: 'random' })
              void audioEngine.playTracks(tracks, Math.floor(Math.random() * tracks.length))
            }}
          >
            <ShuffleIcon size={13} />
            {t('player.shuffle')}
          </button>
          <button type="button" className="mp-icon-btn" title="重命名" onClick={() => setEditing(true)}>
            <EditIcon size={15} />
          </button>
          <button
            type="button"
            className="mp-icon-btn"
            title="删除歌单"
            onClick={() => {
              void musicApi.deletePlaylist(playlist.id).then(() => {
                void libraryStore.refreshPlaylists()
                libraryStore.toast(`已删除歌单「${playlist.name}」`, 'info')
                navStore.navigate({ view: 'discover' })
              })
            }}
          >
            <TrashIcon size={15} />
          </button>
        </div>
      </div>

      {tracks.length === 0 ? (
        <EmptyState
          icon={<PlaylistIcon size={34} />}
          title="歌单还是空的"
          description="在任意歌曲右键菜单中选择「添加到歌单」，或直接让 DSH AI 帮你组歌单。"
        />
      ) : (
        <TrackList
          tracks={tracks}
          showSource
          onRemoveFromPlaylist={(tr) => {
            void musicApi.updatePlaylist(playlist.id, { remove: [tr.key] }).then((res) => {
              setPlaylist(res.playlist)
              void libraryStore.refreshPlaylists()
              libraryStore.toast('已从歌单移除', 'info')
            })
          }}
        />
      )}
    </div>
  )
}

type CloudSort = 'default' | 'reverse' | 'title' | 'artist' | 'heart'

export function CloudPlaylistView({
  provider,
  id,
  name,
  kind,
}: {
  provider: OnlineProvider
  id: string
  name: string
  kind?: string
}) {
  const { likeLevels, authVersion } = useStore(libraryStore)
  const cacheKey = `${provider}:${id}`
  const [tracks, setTracks] = useState<UnifiedTrack[]>(() => viewCache.cloudPlaylist.get(cacheKey)?.tracks ?? [])
  const [loading, setLoading] = useState(() => !viewCache.cloudPlaylist.has(cacheKey))
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsRelogin, setNeedsRelogin] = useState(false)
  const [sort, setSort] = useState<CloudSort>('default')
  const [heartFilter, setHeartFilter] = useState<0 | LikeLevel>(0)
  const reqSeqRef = useRef(0)

  const fetchSongs = (force: boolean) => {
    const hit = viewCache.cloudPlaylist.get(cacheKey)
    if (!force && hit && hit.tracks.length > 0) {
      setTracks(hit.tracks)
      setError(null)
      setNeedsRelogin(false)
      setLoading(false)
      return
    }
    const seq = ++reqSeqRef.current
    setError(null)
    setNeedsRelogin(false)
    if (hit && hit.tracks.length > 0) setRefreshing(true)
    else if (tracks.length > 0 && force) setRefreshing(true)
    else setLoading(true)

    void musicApi
      .getCloudPlaylistSongs(provider, id, kind, force)
      .then((res) => {
        if (reqSeqRef.current !== seq) return
        const list = res.tracks || []
        if (list.length > 0) {
          viewCache.cloudPlaylist.set(cacheKey, { tracks: list, fetchedAt: Date.now() })
        } else {
          viewCache.cloudPlaylist.delete(cacheKey)
        }
        setTracks(list)
        setError(null)
        setNeedsRelogin(false)
        setLoading(false)
        setRefreshing(false)
        if (force) libraryStore.toast(`已同步歌单「${name}」（${list.length} 首）`, 'success')
      })
      .catch((err) => {
        if (reqSeqRef.current !== seq) return
        const msg = err instanceof Error ? err.message : '歌单同步失败，请稍后重试'
        const isAuth =
          err instanceof MusicApiError &&
          (err.action === 'relogin' || err.code === 'AUTH_EXPIRED' || err.status === 401)
        setError(msg)
        setNeedsRelogin(isAuth)
        setLoading(false)
        setRefreshing(false)
        libraryStore.toast(msg, 'error')
      })
  }

  useEffect(() => {
    const hit = viewCache.cloudPlaylist.get(cacheKey)
    if (hit && hit.tracks.length > 0) {
      setTracks(hit.tracks)
      setError(null)
      setNeedsRelogin(false)
      setLoading(false)
      return
    }
    setTracks([])
    fetchSongs(false)
  }, [cacheKey, kind, authVersion])

  const displayed = useMemo(() => {
    let list = tracks.map((tr) => ({
      ...tr,
      likeLevel: (likeLevels[tr.key] ?? tr.likeLevel ?? 0) as LikeLevel,
    }))
    if (heartFilter > 0) list = list.filter((tr) => tr.likeLevel === heartFilter)
    if (sort === 'reverse') list = list.slice().reverse()
    else if (sort === 'title') list = list.slice().sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
    else if (sort === 'artist') list = list.slice().sort((a, b) => a.artist.localeCompare(b.artist, 'zh-CN'))
    else if (sort === 'heart') list = list.slice().sort((a, b) => b.likeLevel - a.likeLevel)
    return list
  }, [tracks, likeLevels, sort, heartFilter])

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title">{name}</h1>
          <p className="mp-view-subtitle">
            {sourceLabel(provider)} 云端歌单 · 共 {displayed.length} 首
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            disabled={displayed.length === 0}
            onClick={() => void audioEngine.playTracks(displayed, 0)}
          >
            <PlayIcon size={13} />
            {t('player.playAll')}
          </button>
          <button
            type="button"
            className="mp-btn"
            disabled={displayed.length === 0}
            onClick={() => {
              audioEngine.setMode({ order: 'random' })
              void audioEngine.playTracks(displayed, Math.floor(Math.random() * displayed.length))
            }}
          >
            <ShuffleIcon size={13} />
            {t('player.shuffle')}
          </button>
          <button
            type="button"
            className="mp-btn mp-btn-ghost"
            disabled={loading || refreshing}
            title="从云端强制刷新最新曲目"
            onClick={() => fetchSongs(true)}
          >
            <RefreshIcon size={13} />
            {refreshing ? '同步中…' : t('common.refresh')}
          </button>
        </div>
      </div>

      {error && tracks.length > 0 ? (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '10px 14px',
            marginBottom: 12,
            borderRadius: 'var(--mp-r-md)',
            border: '1px solid color-mix(in srgb, var(--mp-danger) 35%, transparent)',
            background: 'color-mix(in srgb, var(--mp-danger) 10%, transparent)',
            fontSize: 12.5,
            color: 'var(--mp-text-1)',
          }}
        >
          <span>{error}（已保留上次缓存曲目）</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {needsRelogin ? (
              <button
                type="button"
                className="mp-btn mp-btn-sm mp-btn-primary"
                onClick={() => navStore.openModal({ kind: 'qr-login', provider })}
              >
                重新扫码登录
              </button>
            ) : null}
            <button type="button" className="mp-btn mp-btn-sm" onClick={() => fetchSongs(true)}>
              重试
            </button>
          </div>
        </div>
      ) : null}

      {/* Filter bar NEVER hides on empty state */}
      <div className="mp-toolbar">
        {([0, 1, 2, 3] as const).map((lv) => (
          <button
            key={lv}
            type="button"
            className={`mp-chip is-heart ${heartFilter === lv ? 'is-active' : ''}`}
            onClick={() => setHeartFilter(lv)}
          >
            {lv === 0 ? '全部' : `${lv} 心`}
          </button>
        ))}

        <div style={{ marginLeft: 'auto' }}>
          <Dropdown
            prefix="排序"
            value={sort}
            onChange={setSort}
            options={[
              { value: 'default', label: '歌单默认顺序' },
              { value: 'reverse', label: '倒序（最新在前）' },
              { value: 'heart', label: '红心等级' },
              { value: 'title', label: '歌名 A–Z' },
              { value: 'artist', label: '歌手 A–Z' },
            ]}
          />
        </div>
      </div>

      {loading ? (
        <div className="mp-empty">{t('common.loading')}</div>
      ) : displayed.length === 0 ? (
        <EmptyState
          title={
            error
              ? needsRelogin
                ? `${sourceLabel(provider)} 登录已过期`
                : '歌单加载失败'
              : heartFilter > 0
                ? `该歌单中暂无 ${heartFilter} 心歌曲`
                : '歌单为空'
          }
          description={error || undefined}
          action={
            error ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {needsRelogin ? (
                  <button
                    type="button"
                    className="mp-btn mp-btn-primary"
                    onClick={() => navStore.openModal({ kind: 'qr-login', provider })}
                  >
                    重新扫码登录
                  </button>
                ) : null}
                <button type="button" className="mp-btn" onClick={() => fetchSongs(true)}>
                  重试同步
                </button>
              </div>
            ) : heartFilter > 0 ? (
              <button type="button" className="mp-btn mp-btn-primary" onClick={() => setHeartFilter(0)}>
                重置红心筛选
              </button>
            ) : null
          }
        />
      ) : (
        <TrackList tracks={displayed} showSource={false} />
      )}
    </div>
  )
}

export function TopListView({ provider, list }: { provider: OnlineProvider; list: TopListSummary }) {
  const cacheKey = `${provider}:${list.id}`
  const [tracks, setTracks] = useState<UnifiedTrack[]>(() => viewCache.toplist.get(cacheKey)?.tracks ?? [])
  const [loading, setLoading] = useState(() => !viewCache.toplist.has(cacheKey))

  const loadList = (force: boolean) => {
    const hit = viewCache.toplist.get(cacheKey)
    if (!force && hit) {
      setTracks(hit.tracks)
      setLoading(false)
      return
    }
    setLoading(true)
    void musicApi
      .getTopListSongs(provider, list.id, 60, force)
      .then((res) => {
        const items = res.tracks || []
        viewCache.toplist.set(cacheKey, { tracks: items, fetchedAt: Date.now() })
        setTracks(items)
        setLoading(false)
      })
      .catch(() => {
        setLoading(false)
      })
  }

  useEffect(() => {
    loadList(false)
  }, [cacheKey])

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="mp-icon-btn"
              onClick={() => navStore.navigate({ view: 'discover' })}
              title="返回发现"
            >
              <ChevronLeftIcon size={18} />
            </button>
            {list.name}
          </h1>
          <p className="mp-view-subtitle">
            {sourceLabel(provider)} 榜单 {list.updateFreq ? `· ${list.updateFreq}` : ''} · {tracks.length} 首
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            disabled={tracks.length === 0}
            onClick={() => void audioEngine.playTracks(tracks, 0)}
          >
            <PlayIcon size={13} />
            {t('player.playAll')}
          </button>
          <button
            type="button"
            className="mp-btn mp-btn-ghost"
            disabled={loading}
            onClick={() => loadList(true)}
          >
            <RefreshIcon size={13} />
            {t('common.refresh')}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="mp-empty">{t('common.loading')}</div>
      ) : tracks.length === 0 ? (
        <EmptyState title="暂无榜单曲目" />
      ) : (
        <TrackList tracks={tracks} showSource={false} />
      )}
    </div>
  )
}
