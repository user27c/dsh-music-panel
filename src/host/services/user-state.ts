import type {
  LikeLevel,
  OnlineProvider,
  PlaybackPersistedState,
  StatsArtistRow,
  StatsDailyPoint,
  StatsRange,
  StatsResponse,
  StatsTrackRow,
  TrackKey,
  TrackMetaSnapshot,
  TrackSource,
  UnifiedTrack,
} from '../../shared/types.ts'
import { isOnlineProvider, legacyPathFromKey, localDayKey, parseTrackKey, trackFromSnapshot } from '../../shared/track.ts'
import type { MusicDatabase } from '../storage/db.ts'

const MAX_PLAYS = 10_000_000
const MAX_HISTORY = 500
const KEEP_DAYS = 400
const MAX_QUEUE = 500

function safeInt(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

function safeSeconds(v: unknown): number {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.round(n * 10) / 10
}

function clampLevel(v: unknown): LikeLevel {
  const n = Math.max(0, Math.min(3, Math.trunc(Number(v) || 0)))
  return n as LikeLevel
}

function sanitizeMeta(raw: unknown): Partial<TrackMetaSnapshot> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
  const title = text(r.title, 200)
  const artist = text(r.artist, 200)
  const album = text(r.album, 200)
  const coverUrl = text(r.coverUrl, 600)
  const durationSec = safeSeconds(r.durationSec)
  if (!title && !artist && !album && !coverUrl && !durationSec) return null
  return { title, artist, album, coverUrl, durationSec }
}

function parseMetaJson(raw: string | null | undefined): Partial<TrackMetaSnapshot> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as Partial<TrackMetaSnapshot>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export interface UserStateEntry {
  trackKey: TrackKey
  source: TrackSource
  likeLevel: LikeLevel
  likedAt: number
  lyricOffsetMs: number
  lastPositionSec: number | null
  plays: number
  playSeconds: number
  lastPlayedAt: number
  meta: Partial<TrackMetaSnapshot>
}

export interface UserStateService {
  getState: (key: TrackKey) => UserStateEntry | null
  getAllStatesMap: () => Map<TrackKey, UserStateEntry>
  setLikeLevel: (key: TrackKey, level: number, meta?: unknown) => LikeLevel
  toggleFavoriteLocal: (key: TrackKey) => { favorite: boolean; level: LikeLevel }
  listLiked: (options?: { source?: TrackSource | 'all'; level?: LikeLevel }) => UnifiedTrack[]
  getLikeLevelsMap: (provider?: OnlineProvider) => Record<string, LikeLevel>
  recordListening: (
    key: TrackKey,
    options: { deltaPlays?: number; seconds?: number; positionSec?: number; meta?: unknown; absolutePlays?: number },
  ) => { plays: number; playSeconds: number; lastPlayedAt: number }
  setPosition: (key: TrackKey, seconds: number) => number
  getPosition: (key: TrackKey) => number | null
  setLyricOffset: (key: TrackKey, offsetMs: number) => number
  getLyricOffset: (key: TrackKey) => number
  recordHistory: (key: TrackKey, meta?: unknown) => void
  listHistory: (options?: { source?: TrackSource | 'all'; limit?: number }) => UnifiedTrack[]
  removeHistory: (key: TrackKey) => boolean
  clearHistory: (source?: TrackSource) => number
  summarizeStats: (range: StatsRange) => StatsResponse
  legacyPlayCountsAll: () => Record<string, Record<string, { plays: number; seconds: number; lastAt: number; meta: Partial<TrackMetaSnapshot> | null }>>
  readPlayback: () => PlaybackPersistedState | null
  writePlayback: (raw: unknown) => PlaybackPersistedState | null
}

export function createUserStateService(musicDb: MusicDatabase): UserStateService {
  const { db, transaction } = musicDb

  const selectOne = db.prepare('SELECT * FROM track_user_state WHERE track_key = ?')
  const selectAll = db.prepare('SELECT * FROM track_user_state')
  const selectIndexByKey = db.prepare('SELECT * FROM track_index WHERE track_key = ?')

  function mapRow(row: Record<string, unknown>): UserStateEntry {
    return {
      trackKey: String(row.track_key),
      source: String(row.source) as TrackSource,
      likeLevel: clampLevel(row.like_level),
      likedAt: safeInt(row.liked_at),
      lyricOffsetMs: safeInt(row.lyric_offset_ms),
      lastPositionSec:
        row.last_position_sec !== null && row.last_position_sec !== undefined
          ? Number(row.last_position_sec)
          : null,
      plays: safeInt(row.total_plays),
      playSeconds: safeSeconds(row.total_seconds),
      lastPlayedAt: safeInt(row.last_played_at),
      meta: parseMetaJson(row.meta_json as string | null),
    }
  }

  function mergeMetaJson(existingJson: string | null | undefined, incoming: unknown): string | null {
    const clean = sanitizeMeta(incoming)
    if (!clean) return existingJson ?? null
    const prev = parseMetaJson(existingJson)
    const merged = {
      title: clean.title || prev.title || '',
      artist: clean.artist || prev.artist || '',
      album: clean.album || prev.album || '',
      coverUrl: clean.coverUrl || prev.coverUrl || '',
      durationSec: clean.durationSec || prev.durationSec || 0,
    }
    return JSON.stringify(merged)
  }

  function pruneOldDaily(trackKey: TrackKey, now: number): void {
    const cutoff = localDayKey(now - (KEEP_DAYS - 1) * 86_400_000)
    db.prepare('DELETE FROM daily_stats WHERE track_key = ? AND day_key < ?').run(trackKey, cutoff)
  }

  function hydrateTrack(
    key: TrackKey,
    source: TrackSource,
    meta: Partial<TrackMetaSnapshot>,
    state?: Partial<UserStateEntry>,
  ): UnifiedTrack {
    const parsed = parseTrackKey(key)
    const path = legacyPathFromKey(key)
    if (source === 'local') {
      const idx = selectIndexByKey.get(key) as Record<string, unknown> | undefined
      if (idx) {
        return {
          key,
          path: String(idx.abs_path),
          source: 'local',
          absPath: String(idx.abs_path),
          folder: String(idx.folder_rel || ''),
          name: String(idx.name || ''),
          ext: String(idx.ext || ''),
          size: Number(idx.size_bytes) || 0,
          mtime: Number(idx.mtime_ms) || 0,
          title: String(idx.title || meta.title || path),
          artist: String(idx.artist || meta.artist || ''),
          album: String(idx.album || meta.album || ''),
          year: Number(idx.year) || 0,
          durationSec: Number(idx.duration_sec) || meta.durationSec || 0,
          hasCover: Number(idx.has_cover) === 1,
          quality: {
            codec: String(idx.codec || ''),
            bitrate: Number(idx.bitrate) || 0,
            sampleRate: Number(idx.sample_rate) || 0,
          },
          likeLevel: state?.likeLevel ?? 0,
          plays: state?.plays ?? 0,
          playSeconds: state?.playSeconds ?? 0,
          lastPlayedAt: state?.lastPlayedAt ?? 0,
          addedAt: state?.likedAt || Number(idx.first_seen_at) || 0,
          py: String(idx.py_full || ''),
          pyf: String(idx.py_initials || ''),
        }
      }
    }
    return {
      key,
      path,
      source,
      providerId: parsed && parsed.source !== 'local' ? parsed.id : undefined,
      absPath: parsed && parsed.source === 'local' ? parsed.absPath : undefined,
      title: meta.title || (parsed && parsed.source !== 'local' ? parsed.id : path),
      artist: meta.artist || '',
      album: meta.album || '',
      durationSec: Number(meta.durationSec) || 0,
      coverUrl: meta.coverUrl || '',
      hasCover: Boolean(meta.hasCover),
      likeLevel: state?.likeLevel ?? 0,
      plays: state?.plays ?? 0,
      playSeconds: state?.playSeconds ?? 0,
      lastPlayedAt: state?.lastPlayedAt ?? 0,
      addedAt: state?.likedAt ?? 0,
    }
  }

  return {
    getState(key) {
      const row = selectOne.get(key) as Record<string, unknown> | undefined
      return row ? mapRow(row) : null
    },

    getAllStatesMap() {
      const map = new Map<TrackKey, UserStateEntry>()
      const rows = selectAll.all() as Record<string, unknown>[]
      for (const row of rows) {
        const entry = mapRow(row)
        map.set(entry.trackKey, entry)
      }
      return map
    },

    setLikeLevel(key, rawLevel, meta) {
      const parsed = parseTrackKey(key)
      if (!parsed) return 0
      const level = clampLevel(rawLevel)
      const now = Date.now()
      return transaction(() => {
        const prev = selectOne.get(parsed.key) as Record<string, unknown> | undefined
        const metaJson = mergeMetaJson(prev?.meta_json as string | null, meta)
        const likedAt = level > 0 ? (safeInt(prev?.liked_at) > 0 ? safeInt(prev?.liked_at) : now) : 0
        db.prepare(`
          INSERT INTO track_user_state (track_key, source, like_level, liked_at, meta_json)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(track_key) DO UPDATE SET
            like_level = excluded.like_level,
            liked_at = excluded.liked_at,
            meta_json = COALESCE(excluded.meta_json, track_user_state.meta_json)
        `).run(parsed.key, parsed.source, level, likedAt, metaJson)
        return level
      })
    },

    toggleFavoriteLocal(key) {
      const parsed = parseTrackKey(key)
      if (!parsed) return { favorite: false, level: 0 }
      const current = this.getState(parsed.key)?.likeLevel ?? 0
      const next: LikeLevel = current > 0 ? 0 : 1
      this.setLikeLevel(parsed.key, next)
      return { favorite: next > 0, level: next }
    },

    listLiked(options = {}) {
      const sourceFilter = options.source && options.source !== 'all' ? options.source : null
      const levelFilter = options.level && options.level > 0 ? options.level : null
      let sql = 'SELECT * FROM track_user_state WHERE like_level > 0'
      const params: (string | number)[] = []
      if (sourceFilter) {
        sql += ' AND source = ?'
        params.push(sourceFilter)
      }
      if (levelFilter) {
        sql += ' AND like_level = ?'
        params.push(levelFilter)
      }
      sql += ' ORDER BY liked_at DESC, like_level DESC'
      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[]
      return rows.map((r) => {
        const entry = mapRow(r)
        return hydrateTrack(entry.trackKey, entry.source, entry.meta, entry)
      })
    },

    getLikeLevelsMap(provider) {
      const rows = provider
        ? (db.prepare('SELECT track_key, like_level FROM track_user_state WHERE source = ? AND like_level > 0').all(provider) as Record<string, unknown>[])
        : (db.prepare('SELECT track_key, like_level FROM track_user_state WHERE like_level > 0').all() as Record<string, unknown>[])
      const out: Record<string, LikeLevel> = {}
      for (const r of rows) {
        const key = String(r.track_key)
        const level = clampLevel(r.like_level)
        if (provider) {
          const parsed = parseTrackKey(key)
          if (parsed && parsed.source === provider) out[parsed.id] = level
        } else {
          out[key] = level
        }
      }
      return out
    },

    recordListening(key, options) {
      const parsed = parseTrackKey(key)
      if (!parsed) return { plays: 0, playSeconds: 0, lastPlayedAt: 0 }
      const now = Date.now()
      const day = localDayKey(now)
      return transaction(() => {
        const prev = selectOne.get(parsed.key) as Record<string, unknown> | undefined
        const prevPlays = safeInt(prev?.total_plays)
        const prevSeconds = safeSeconds(prev?.total_seconds)
        const metaJson = mergeMetaJson(prev?.meta_json as string | null, options.meta)

        let nextPlays = prevPlays
        let deltaPlays = 0
        if (options.absolutePlays !== undefined) {
          nextPlays = Math.max(0, Math.min(MAX_PLAYS, safeInt(options.absolutePlays)))
        } else if (options.deltaPlays !== undefined) {
          deltaPlays = safeInt(options.deltaPlays)
          nextPlays = Math.max(0, Math.min(MAX_PLAYS, prevPlays + deltaPlays))
        }
        const addSec = safeSeconds(options.seconds)
        const nextSeconds = safeSeconds(prevSeconds + addSec)
        const pos =
          options.positionSec !== undefined && Number.isFinite(Number(options.positionSec))
            ? Math.max(0, Math.round(Number(options.positionSec) * 10) / 10)
            : (prev?.last_position_sec as number | null ?? null)

        db.prepare(`
          INSERT INTO track_user_state (
            track_key, source, total_plays, total_seconds, last_played_at, last_position_sec, meta_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(track_key) DO UPDATE SET
            total_plays = excluded.total_plays,
            total_seconds = excluded.total_seconds,
            last_played_at = excluded.last_played_at,
            last_position_sec = COALESCE(excluded.last_position_sec, track_user_state.last_position_sec),
            meta_json = COALESCE(excluded.meta_json, track_user_state.meta_json)
        `).run(parsed.key, parsed.source, nextPlays, nextSeconds, now, pos, metaJson)

        if (deltaPlays !== 0 || addSec > 0) {
          const prevBucket = db
            .prepare('SELECT plays, seconds FROM daily_stats WHERE track_key = ? AND day_key = ?')
            .get(parsed.key, day) as { plays: number; seconds: number } | undefined
          const bPlays = Math.max(0, Math.min(MAX_PLAYS, (prevBucket?.plays ?? 0) + deltaPlays))
          const bSec = safeSeconds((prevBucket?.seconds ?? 0) + addSec)
          if (bPlays > 0 || bSec > 0) {
            db.prepare(`
              INSERT INTO daily_stats (track_key, day_key, plays, seconds, last_at)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(track_key, day_key) DO UPDATE SET
                plays = excluded.plays, seconds = excluded.seconds, last_at = excluded.last_at
            `).run(parsed.key, day, bPlays, bSec, now)
          }
          pruneOldDaily(parsed.key, now)
        }

        return { plays: nextPlays, playSeconds: nextSeconds, lastPlayedAt: now }
      })
    },

    setPosition(key, seconds) {
      const parsed = parseTrackKey(key)
      if (!parsed) return 0
      const value = Math.max(0, Math.round((Number(seconds) || 0) * 10) / 10)
      db.prepare(`
        INSERT INTO track_user_state (track_key, source, last_position_sec)
        VALUES (?, ?, ?)
        ON CONFLICT(track_key) DO UPDATE SET last_position_sec = excluded.last_position_sec
      `).run(parsed.key, parsed.source, value)
      return value
    },

    getPosition(key) {
      const parsed = parseTrackKey(key)
      if (!parsed) return null
      const row = db.prepare('SELECT last_position_sec FROM track_user_state WHERE track_key = ?').get(parsed.key) as
        | { last_position_sec: number | null }
        | undefined
      return row?.last_position_sec ?? null
    },

    setLyricOffset(key, offsetMs) {
      const parsed = parseTrackKey(key)
      if (!parsed) return 0
      const clamped = Math.max(-60_000, Math.min(60_000, Math.round(Number(offsetMs) || 0)))
      db.prepare(`
        INSERT INTO track_user_state (track_key, source, lyric_offset_ms)
        VALUES (?, ?, ?)
        ON CONFLICT(track_key) DO UPDATE SET lyric_offset_ms = excluded.lyric_offset_ms
      `).run(parsed.key, parsed.source, clamped)
      return clamped
    },

    getLyricOffset(key) {
      const parsed = parseTrackKey(key)
      if (!parsed) return 0
      const row = db.prepare('SELECT lyric_offset_ms FROM track_user_state WHERE track_key = ?').get(parsed.key) as
        | { lyric_offset_ms: number }
        | undefined
      return safeInt(row?.lyric_offset_ms)
    },

    recordHistory(key, meta) {
      const parsed = parseTrackKey(key)
      if (!parsed) return
      const now = Date.now()
      transaction(() => {
        const metaJson = mergeMetaJson(null, meta)
        // Deduplicate consecutive / existing recent entry so list stays crisp.
        db.prepare('DELETE FROM play_history WHERE track_key = ?').run(parsed.key)
        db.prepare('INSERT INTO play_history (track_key, source, played_at, meta_json) VALUES (?, ?, ?, ?)').run(
          parsed.key,
          parsed.source,
          now,
          metaJson,
        )
        // Trim beyond MAX_HISTORY.
        db.prepare(`
          DELETE FROM play_history WHERE id NOT IN (
            SELECT id FROM play_history ORDER BY played_at DESC LIMIT ?
          )
        `).run(MAX_HISTORY)
        if (metaJson) {
          db.prepare(`
            INSERT INTO track_user_state (track_key, source, meta_json)
            VALUES (?, ?, ?)
            ON CONFLICT(track_key) DO UPDATE SET
              meta_json = COALESCE(excluded.meta_json, track_user_state.meta_json)
          `).run(parsed.key, parsed.source, metaJson)
        }
      })
    },

    listHistory(options = {}) {
      const sourceFilter = options.source && options.source !== 'all' ? options.source : null
      const limit = Math.max(1, Math.min(MAX_HISTORY, options.limit ?? 100))
      const rows = sourceFilter
        ? (db.prepare(`
            SELECT h.track_key, h.source, h.played_at, h.meta_json,
                   u.like_level, u.total_plays, u.total_seconds, u.last_played_at, u.meta_json AS u_meta
            FROM play_history h
            LEFT JOIN track_user_state u ON u.track_key = h.track_key
            WHERE h.source = ?
            ORDER BY h.played_at DESC LIMIT ?
          `).all(sourceFilter, limit) as Record<string, unknown>[])
        : (db.prepare(`
            SELECT h.track_key, h.source, h.played_at, h.meta_json,
                   u.like_level, u.total_plays, u.total_seconds, u.last_played_at, u.meta_json AS u_meta
            FROM play_history h
            LEFT JOIN track_user_state u ON u.track_key = h.track_key
            ORDER BY h.played_at DESC LIMIT ?
          `).all(limit) as Record<string, unknown>[])

      return rows.map((r) => {
        const key = String(r.track_key)
        const source = String(r.source) as TrackSource
        const meta = { ...parseMetaJson(r.u_meta as string | null), ...parseMetaJson(r.meta_json as string | null) }
        return hydrateTrack(key, source, meta, {
          likeLevel: clampLevel(r.like_level),
          plays: safeInt(r.total_plays),
          playSeconds: safeSeconds(r.total_seconds),
          lastPlayedAt: safeInt(r.played_at),
        })
      })
    },

    removeHistory(key) {
      const parsed = parseTrackKey(key)
      if (!parsed) return false
      const res = db.prepare('DELETE FROM play_history WHERE track_key = ?').run(parsed.key)
      return Number(res.changes) > 0
    },

    clearHistory(source) {
      const res = source
        ? db.prepare('DELETE FROM play_history WHERE source = ?').run(source)
        : db.prepare('DELETE FROM play_history').run()
      return Number(res.changes)
    },

    summarizeStats(range) {
      const daysCount = range === 'week' ? 7 : range === 'month' ? 30 : range === 'year' ? 365 : 0
      const now = Date.now()
      const since = daysCount > 0 ? localDayKey(now - (daysCount - 1) * 86_400_000) : null

      let rawRows: Array<{
        track_key: string
        source: string
        plays: number
        seconds: number
        last_at: number
        meta_json: string | null
      }>

      if (since === null) {
        rawRows = db
          .prepare(`
            SELECT track_key, source, total_plays AS plays, total_seconds AS seconds,
                   last_played_at AS last_at, meta_json
            FROM track_user_state
            WHERE total_plays > 0 OR total_seconds > 0
          `)
          .all() as typeof rawRows
      } else {
        rawRows = db
          .prepare(`
            SELECT d.track_key, COALESCE(u.source, 'local') AS source,
                   SUM(d.plays) AS plays, SUM(d.seconds) AS seconds,
                   MAX(d.last_at) AS last_at, u.meta_json
            FROM daily_stats d
            LEFT JOIN track_user_state u ON u.track_key = d.track_key
            WHERE d.day_key >= ?
            GROUP BY d.track_key
            HAVING plays > 0 OR seconds > 0
          `)
          .all(since) as typeof rawRows
      }

      // Daily chart points
      const dailyRows = (since === null
        ? db.prepare('SELECT day_key, SUM(plays) AS plays, SUM(seconds) AS seconds FROM daily_stats GROUP BY day_key ORDER BY day_key ASC').all()
        : db.prepare('SELECT day_key, SUM(plays) AS plays, SUM(seconds) AS seconds FROM daily_stats WHERE day_key >= ? GROUP BY day_key ORDER BY day_key ASC').all(since)) as Array<{
        day_key: string
        plays: number
        seconds: number
      }>
      const daily: StatsDailyPoint[] = dailyRows.map((d) => ({
        day: d.day_key,
        plays: safeInt(d.plays),
        seconds: safeSeconds(d.seconds),
      }))

      const rows: StatsTrackRow[] = []
      const artistMap = new Map<string, StatsArtistRow>()
      let totalPlays = 0
      let totalSeconds = 0

      for (const r of rawRows) {
        const key = String(r.track_key)
        const parsed = parseTrackKey(key)
        const source = (parsed?.source ?? r.source) as TrackSource
        const plays = safeInt(r.plays)
        const playSeconds = safeSeconds(r.seconds)
        const meta = parseMetaJson(r.meta_json)
        let title = meta.title || ''
        let artist = meta.artist || ''
        let album = meta.album || ''
        let coverUrl = meta.coverUrl || ''
        let hasCover = false
        let missing = false

        if (source === 'local') {
          const idx = selectIndexByKey.get(key) as Record<string, unknown> | undefined
          if (idx) {
            title = String(idx.title || title || idx.name || key)
            artist = String(idx.artist || artist || '')
            album = String(idx.album || album || '')
            hasCover = Number(idx.has_cover) === 1
          } else {
            missing = true
            title = title || legacyPathFromKey(key).split(/[\\/]/).pop() || key
          }
        } else {
          title = title || (parsed && parsed.source !== 'local' ? parsed.id : key)
        }

        totalPlays += plays
        totalSeconds = safeSeconds(totalSeconds + playSeconds)

        rows.push({
          key,
          source,
          providerId: parsed && parsed.source !== 'local' ? parsed.id : undefined,
          absPath: parsed && parsed.source === 'local' ? parsed.absPath : undefined,
          title,
          artist,
          album,
          coverUrl,
          hasCover,
          plays,
          playSeconds,
          lastPlayedAt: safeInt(r.last_at),
          missing,
        })

        const artistKey = artist.trim() || '未知歌手'
        const existingArtist = artistMap.get(artistKey)
        if (existingArtist) {
          existingArtist.plays += plays
          existingArtist.playSeconds = safeSeconds(existingArtist.playSeconds + playSeconds)
          existingArtist.trackCount += 1
          if (!existingArtist.coverUrl && coverUrl) existingArtist.coverUrl = coverUrl
        } else {
          artistMap.set(artistKey, {
            artist: artistKey,
            plays,
            playSeconds,
            trackCount: 1,
            coverUrl,
            sampleKey: key,
          })
        }
      }

      rows.sort((a, b) => b.playSeconds - a.playSeconds || b.plays - a.plays)
      const topArtists = Array.from(artistMap.values())
        .sort((a, b) => b.playSeconds - a.playSeconds || b.plays - a.plays)
        .slice(0, 20)

      return {
        ok: true,
        range,
        totals: {
          plays: totalPlays,
          playSeconds: totalSeconds,
          trackCount: rows.length,
        },
        rows,
        daily,
        topArtists,
      }
    },

    legacyPlayCountsAll() {
      const rows = db
        .prepare("SELECT track_key, source, total_plays, total_seconds, last_played_at, meta_json FROM track_user_state WHERE source != 'local' AND (total_plays > 0 OR total_seconds > 0)")
        .all() as Array<Record<string, unknown>>
      const out: Record<string, Record<string, { plays: number; seconds: number; lastAt: number; meta: Partial<TrackMetaSnapshot> | null }>> = {}
      for (const r of rows) {
        const parsed = parseTrackKey(String(r.track_key))
        if (!parsed || parsed.source === 'local') continue
        const p = parsed.provider
        if (!out[p]) out[p] = {}
        const meta = parseMetaJson(r.meta_json as string | null)
        out[p][parsed.id] = {
          plays: safeInt(r.total_plays),
          seconds: safeSeconds(r.total_seconds),
          lastAt: safeInt(r.last_played_at),
          meta: Object.keys(meta).length > 0 ? meta : null,
        }
      }
      return out
    },

    readPlayback() {
      const saved = musicDb.getKv<PlaybackPersistedState>('playback')
      if (!saved || !Array.isArray(saved.queue)) return null
      return saved
    },

    writePlayback(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
      const r = raw as Record<string, unknown>
      const rawQueue = Array.isArray(r.queue) ? r.queue : []
      const queue: TrackKey[] = []
      const queueSet = new Set<TrackKey>()
      for (const item of rawQueue) {
        if (typeof item !== 'string' || item === '') continue
        const parsed = parseTrackKey(item)
        if (!parsed) continue
        queue.push(parsed.key)
        queueSet.add(parsed.key)
        if (queue.length >= MAX_QUEUE) break
      }
      const durationSec = safeSeconds(r.durationSec)
      const positionSec = Math.min(safeSeconds(r.positionSec), durationSec > 0 ? durationSec : Number.MAX_SAFE_INTEGER)
      const index = queue.length === 0 ? -1 : Math.max(0, Math.min(queue.length - 1, safeInt(r.index, 0)))
      const loop = r.loop === 'one' || r.loop === 'all' || r.loop === 'none' ? r.loop : 'all'
      const order = r.order === 'random' ? 'random' : 'list'
      const volume = Number.isFinite(Number(r.volume)) ? Math.max(0, Math.min(1, Number(r.volume))) : undefined
      const muted = typeof r.muted === 'boolean' ? r.muted : undefined

      const meta: Record<TrackKey, TrackMetaSnapshot> = {}
      const rawMeta = (r.meta && typeof r.meta === 'object' ? r.meta : r.onlineMeta) as Record<string, Record<string, unknown>> | undefined
      if (rawMeta && typeof rawMeta === 'object') {
        for (const [rawKey, entry] of Object.entries(rawMeta)) {
          const parsed = parseTrackKey(rawKey)
          if (!parsed || !queueSet.has(parsed.key) || !entry || typeof entry !== 'object') continue
          const m = sanitizeMeta(entry)
          meta[parsed.key] = {
            key: parsed.key,
            source: parsed.source,
            providerId: parsed.source !== 'local' ? parsed.id : undefined,
            absPath: parsed.source === 'local' ? parsed.absPath : undefined,
            title: m?.title || '',
            artist: m?.artist || '',
            album: m?.album || '',
            coverUrl: m?.coverUrl || '',
            hasCover: entry.hasCover === true,
            durationSec: m?.durationSec || 0,
          }
        }
      }

      const next: PlaybackPersistedState = {
        queue,
        index,
        positionSec,
        durationSec,
        loop,
        order,
        ...(volume !== undefined ? { volume } : {}),
        ...(muted !== undefined ? { muted } : {}),
        updatedAt: Date.now(),
        meta,
      }
      musicDb.setKv('playback', next)
      return next
    },
  }
}

export function isValidOnlineProvider(value: unknown): value is OnlineProvider {
  return isOnlineProvider(value)
}
export { trackFromSnapshot }
