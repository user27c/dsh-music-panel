/**
 * Unified Listening Stats View:
 * - Week / Month / Year / All ranges across both Local + Online sources
 * - KPI Summary Cards, Daily Activity Bar Chart, Top Tracks & Top Artists tabs
 */

import { useEffect, useState } from 'react'
import type { StatsRange, StatsResponse, UnifiedTrack } from '../../shared/types.ts'
import { legacyPathFromKey } from '../../shared/track.ts'
import { musicApi } from '../api/music-client.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { t } from '../i18n.ts'
import { viewCache } from '../store/stores.ts'
import { BarChartIcon, PlayIcon } from '../components/ui/Icons.tsx'
import { CoverArt, EmptyState, SourceBadge } from '../components/ui/Primitives.tsx'

function formatDurationHuman(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m} 分钟`
  return `${s} 秒`
}

export function StatsView() {
  const [range, setRange] = useState<StatsRange>('month')
  const [subTab, setSubTab] = useState<'tracks' | 'artists'>('tracks')
  const [data, setData] = useState<StatsResponse | null>(
    () => (viewCache.stats.get('month')?.data as StatsResponse | undefined) ?? null,
  )
  const [loading, setLoading] = useState(() => !viewCache.stats.has('month'))

  useEffect(() => {
    let cancelled = false
    const hit = viewCache.stats.get(range)?.data as StatsResponse | undefined
    if (hit) {
      setData(hit)
      setLoading(false)
    } else {
      setLoading(true)
    }
    void musicApi
      .getStats(range)
      .then((res) => {
        if (!cancelled) {
          viewCache.stats.set(range, { data: res, fetchedAt: Date.now() })
          setData(res)
          setLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled && !hit) {
          setData(null)
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [range])

  const daily = data?.daily ?? []
  const maxSec = Math.max(1, ...daily.map((d) => d.seconds || d.plays * 60))

  const playStatRows = (startIdx: number) => {
    if (!data?.rows.length) return
    const tracks: UnifiedTrack[] = data.rows.map((r) => ({
      key: r.key,
      path: legacyPathFromKey(r.key),
      source: r.source,
      providerId: r.providerId,
      absPath: r.absPath,
      title: r.title,
      artist: r.artist,
      album: r.album,
      durationSec: 0,
      coverUrl: r.coverUrl,
      hasCover: r.hasCover,
      likeLevel: 0,
      plays: r.plays,
      playSeconds: r.playSeconds,
    }))
    void audioEngine.playTracks(tracks, startIdx)
  }

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title">{t('stats.title')}</h1>
          <p className="mp-view-subtitle">{t('stats.subtitle')}</p>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {(['week', 'month', 'year', 'all'] as StatsRange[]).map((r) => (
            <button
              key={r}
              type="button"
              className={`mp-chip ${range === r ? 'is-active' : ''}`}
              onClick={() => setRange(r)}
            >
              {t(`stats.${r}`)}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="mp-empty">{t('common.loading')}</div>
      ) : !data || data.totals.plays === 0 ? (
        <EmptyState
          icon={<BarChartIcon size={36} />}
          title="还没有听歌统计数据"
          description="听满半首或 4 分钟以上后，系统会自动记录本地与在线播放次数和有效时长。"
        />
      ) : (
        <>
          <div className="mp-stats-cards">
            <div className="mp-stat-card">
              <div className="mp-stat-label">{t('stats.totalPlays')}</div>
              <div className="mp-stat-value">{data.totals.plays}</div>
            </div>
            <div className="mp-stat-card">
              <div className="mp-stat-label">{t('stats.totalTime')}</div>
              <div className="mp-stat-value">{formatDurationHuman(data.totals.playSeconds)}</div>
            </div>
            <div className="mp-stat-card">
              <div className="mp-stat-label">{t('stats.uniqueTracks')}</div>
              <div className="mp-stat-value">{data.totals.trackCount}</div>
            </div>
          </div>

          {daily.length > 0 ? (
            <div className="mp-chart-card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{t('stats.dailyTrend')}</div>
                <div style={{ fontSize: 11.5, color: 'var(--mp-text-3)' }}>
                  {daily.length} 个活跃日 · 单日峰值 {Math.max(...daily.map((d) => d.plays))} 次
                </div>
              </div>
              <div className="mp-bars" style={{ borderBottom: '1px solid var(--mp-border-1)', paddingBottom: 6 }}>
                {daily.slice(-30).map((pt) => {
                  const score = pt.seconds || pt.plays * 60
                  const pct = Math.max(8, Math.round((score / maxSec) * 100))
                  return (
                    <div
                      key={pt.day}
                      className="mp-bar-col"
                      title={`${pt.day}：${pt.plays} 次 · ${formatDurationHuman(pt.seconds)}`}
                    >
                      <span className="mp-bar-val">{pt.plays}</span>
                      <div className="mp-bar-fill" style={{ height: `${pct}%` }} />
                      <span className="mp-bar-label">{pt.day.slice(5)}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : null}

          <div className="mp-toolbar">
            <button
              type="button"
              className={`mp-chip ${subTab === 'tracks' ? 'is-active' : ''}`}
              onClick={() => setSubTab('tracks')}
            >
              {t('stats.topTracks')} ({data.rows.length})
            </button>
            <button
              type="button"
              className={`mp-chip ${subTab === 'artists' ? 'is-active' : ''}`}
              onClick={() => setSubTab('artists')}
            >
              {t('stats.topArtists')} ({data.topArtists.length})
            </button>
          </div>

          {subTab === 'tracks' ? (
            <div className="mp-track-list">
              {data.rows.slice(0, 50).map((row, idx) => (
                <div
                  key={row.key}
                  className="mp-stat-row"
                  onDoubleClick={() => playStatRows(idx)}
                >
                  <div className="mp-track-idx">{idx + 1}</div>
                  <CoverArt
                    url={row.coverUrl}
                    track={{
                      key: row.key,
                      path: legacyPathFromKey(row.key),
                      source: row.source,
                      absPath: row.absPath,
                      title: row.title,
                      artist: row.artist,
                      album: row.album,
                      durationSec: 0,
                      coverUrl: row.coverUrl,
                      hasCover: row.hasCover,
                      likeLevel: 0,
                      plays: row.plays,
                    }}
                    size={40}
                  />
                  <div className="mp-track-meta">
                    <div className="mp-track-title-row">
                      <span className="mp-track-title">{row.title}</span>
                      <SourceBadge source={row.source} />
                    </div>
                    <div className="mp-track-sub">{row.artist || '未知歌手'}</div>
                  </div>
                  <div className="mp-track-album" style={{ textAlign: 'right' }}>
                    {formatDurationHuman(row.playSeconds)}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <span className="mp-badge mp-num">{row.plays} 次</span>
                  </div>
                  <button
                    type="button"
                    className="mp-icon-btn"
                    title="播放"
                    onClick={() => playStatRows(idx)}
                  >
                    <PlayIcon size={14} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="mp-track-list">
              {data.topArtists.map((art, idx) => (
                <div key={art.artist} className="mp-stat-row">
                  <div className="mp-track-idx">{idx + 1}</div>
                  <CoverArt url={art.coverUrl} size={40} radius="50%" />
                  <div className="mp-track-meta">
                    <div className="mp-track-title">{art.artist}</div>
                    <div className="mp-track-sub">{art.trackCount} 首曲目</div>
                  </div>
                  <div className="mp-track-album" style={{ textAlign: 'right' }}>
                    {formatDurationHuman(art.playSeconds)}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <span className="mp-badge mp-num">{art.plays} 次</span>
                  </div>
                  <div />
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
