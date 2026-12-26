/**
 * Discover View: Daily Picks, Top Charts (TopLists), Recommended Playlists & Jump Back In.
 */

import { useEffect, useState } from 'react'
import type { OnlinePlaylistSummary, OnlineProvider, TopListSummary, UnifiedTrack } from '../../shared/types.ts'
import { musicApi } from '../api/music-client.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { sourceLabel, t } from '../i18n.ts'
import { libraryStore, navStore, useStore, viewCache } from '../store/stores.ts'
import { CompassIcon, PlayIcon, RefreshIcon, SettingsIcon } from '../components/ui/Icons.tsx'
import { CoverArt, EmptyState } from '../components/ui/Primitives.tsx'
import { TrackList } from '../components/track/TrackList.tsx'

export function DiscoverView() {
  const { initialized, config, providers } = useStore(libraryStore)
  const enabled = config.onlineSources
  const [provider, setProvider] = useState<OnlineProvider>(() => enabled[0] || 'kugou')
  const isLoggedIn = Boolean(providers[provider]?.loggedIn)
  const discoverKey = `${provider}:${isLoggedIn ? 'in' : 'out'}` as OnlineProvider
  const cached = viewCache.discover.get(discoverKey)
  const [daily, setDaily] = useState<UnifiedTrack[]>(() => cached?.daily ?? [])
  const [toplists, setToplists] = useState<TopListSummary[]>(() => cached?.toplists ?? [])
  const [recPlaylists, setRecPlaylists] = useState<OnlinePlaylistSummary[]>(() => cached?.recPlaylists ?? [])
  const [recentQuick, setRecentQuick] = useState<UnifiedTrack[]>(() => viewCache.recentQuick ?? [])
  const [loading, setLoading] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    if (enabled.length > 0 && !enabled.includes(provider)) {
      setProvider(enabled[0]!)
    }
  }, [enabled, provider])

  useEffect(() => {
    let cancelled = false
    void musicApi
      .getHistory('all', 8)
      .then((res) => {
        if (!cancelled) {
          const list = res.tracks || []
          viewCache.recentQuick = list
          setRecentQuick(list)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!initialized || enabled.length === 0) return
    const force = reloadTick > 0
    const hit = viewCache.discover.get(discoverKey)
    if (!force && hit) {
      setDaily(hit.daily)
      setToplists(hit.toplists)
      setRecPlaylists(hit.recPlaylists)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)

    Promise.allSettled([
      isLoggedIn ? musicApi.discover(provider, 'daily', force) : Promise.resolve({ ok: true as const, tracks: [] }),
      musicApi.getTopLists(provider, force),
      musicApi.getRecommendedPlaylists(provider, force),
    ]).then(([dRes, tRes, pRes]) => {
      if (cancelled) return
      const nextDaily = dRes.status === 'fulfilled' ? dRes.value.tracks || [] : []
      const nextTop = tRes.status === 'fulfilled' ? (tRes.value.lists || []).slice(0, 12) : []
      const nextRec = pRes.status === 'fulfilled' ? (pRes.value.playlists || []).slice(0, 12) : []
      viewCache.discover.set(discoverKey, {
        daily: nextDaily,
        toplists: nextTop,
        recPlaylists: nextRec,
        fetchedAt: Date.now(),
      })
      setDaily(nextDaily)
      setToplists(nextTop)
      setRecPlaylists(nextRec)
      setLoading(false)
    })

    return () => {
      cancelled = true
    }
  }, [initialized, provider, discoverKey, isLoggedIn, enabled.length, reloadTick])

  const loggedIn = isLoggedIn

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title">{t('discover.title')}</h1>
          <p className="mp-view-subtitle">{t('discover.subtitle')}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {enabled.map((src) => (
            <button
              key={src}
              type="button"
              className={`mp-chip ${provider === src ? 'is-active' : ''}`}
              onClick={() => setProvider(src)}
            >
              {sourceLabel(src)}
            </button>
          ))}
          <button
            type="button"
            className="mp-icon-btn"
            title={t('common.refresh')}
            onClick={() => setReloadTick((v) => v + 1)}
          >
            <RefreshIcon size={15} />
          </button>
        </div>
      </div>

      {/* Quick Jump Back In */}
      {recentQuick.length > 0 ? (
        <section className="mp-section-block">
          <div className="mp-section-head">
            <h2 className="mp-section-title">{t('discover.recentQuick')}</h2>
            <button
              type="button"
              className="mp-btn mp-btn-sm mp-btn-ghost"
              onClick={() => navStore.navigate({ view: 'recent' })}
            >
              查看全部
            </button>
          </div>
          <div className="mp-discover-hero">
            {recentQuick.slice(0, 4).map((track) => (
              <button
                key={track.key}
                type="button"
                className="mp-hero-tile"
                onClick={() => void audioEngine.playTracks(recentQuick, recentQuick.indexOf(track))}
              >
                <CoverArt track={track} size={52} radius={10} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="mp-track-title">{track.title}</div>
                  <div className="mp-track-sub">{track.artist || '未知歌手'}</div>
                </div>
                <PlayIcon size={16} />
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {enabled.length === 0 ? (
        <EmptyState
          icon={<CompassIcon size={34} />}
          title={t('discover.noOnline')}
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
      ) : (
        <>
          {/* Daily Recommend */}
          <section className="mp-section-block">
            <div className="mp-section-head">
              <h2 className="mp-section-title">
                {sourceLabel(provider)} · {t('discover.daily')}
              </h2>
              {daily.length > 0 ? (
                <button
                  type="button"
                  className="mp-btn mp-btn-sm mp-btn-primary"
                  onClick={() => void audioEngine.playTracks(daily, 0)}
                >
                  <PlayIcon size={13} />
                  {t('player.playAll')}
                </button>
              ) : !loggedIn ? (
                <button
                  type="button"
                  className="mp-btn mp-btn-sm"
                  onClick={() => navStore.openModal({ kind: 'qr-login', provider })}
                >
                  扫码登录解锁日推
                </button>
              ) : null}
            </div>
            {loading && daily.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--mp-text-3)', padding: '16px 0' }}>{t('common.loading')}</div>
            ) : daily.length > 0 ? (
              <TrackList tracks={daily.slice(0, 12)} showSource={false} />
            ) : (
              <div style={{ fontSize: 12.5, color: 'var(--mp-text-3)', padding: '8px 0' }}>
                {loggedIn ? '今日暂无推荐曲目，点击右上角刷新试试。' : `登录 ${sourceLabel(provider)} 账号即可获取个性化每日推荐与云端歌单。`}
              </div>
            )}
          </section>

          {/* Top Charts */}
          {toplists.length > 0 ? (
            <section className="mp-section-block">
              <div className="mp-section-head">
                <h2 className="mp-section-title">{t('discover.toplists')}</h2>
              </div>
              <div className="mp-grid">
                {toplists.map((list) => (
                  <div
                    key={list.id}
                    className="mp-card"
                    role="button"
                    tabIndex={0}
                    onClick={() => navStore.navigate({ view: 'toplist', provider, list })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') navStore.navigate({ view: 'toplist', provider, list })
                    }}
                  >
                    <div className="mp-card-cover-wrap">
                      <CoverArt url={list.cover} fill radius={10} />
                      <span className="mp-card-play" aria-hidden="true">
                        <PlayIcon size={15} />
                      </span>
                    </div>
                    <div className="mp-card-title">{list.name}</div>
                    <div className="mp-card-sub">{list.updateFreq || sourceLabel(provider)}</div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* Recommended Playlists */}
          {recPlaylists.length > 0 ? (
            <section className="mp-section-block">
              <div className="mp-section-head">
                <h2 className="mp-section-title">{t('discover.recPlaylists')}</h2>
              </div>
              <div className="mp-grid">
                {recPlaylists.map((pl) => (
                  <div
                    key={pl.id}
                    className="mp-card"
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      navStore.navigate({
                        view: 'cloud-playlist',
                        provider,
                        id: pl.id,
                        name: pl.name,
                        kind: 'public',
                      })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        navStore.navigate({
                          view: 'cloud-playlist',
                          provider,
                          id: pl.id,
                          name: pl.name,
                          kind: 'public',
                        })
                      }
                    }}
                  >
                    <div className="mp-card-cover-wrap">
                      <CoverArt url={pl.cover} fill radius={10} />
                      <span className="mp-card-play" aria-hidden="true">
                        <PlayIcon size={15} />
                      </span>
                    </div>
                    <div className="mp-card-title">{pl.name}</div>
                    <div className="mp-card-sub">{pl.creator || `${pl.trackCount} 首`}</div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}
