/**
 * Unified SQLite persistence (`music.db`, WAL mode) via Node built-in `node:sqlite`.
 *
 * Owns indexed, relational, and high-frequency data:
 *   - track_index (persistent local library metadata cache)
 *   - track_user_state (unified like_level 0..3, lyric_offset, position, plays, seconds)
 *   - daily_stats (unified 400-day buckets across local + online)
 *   - play_history (unified cross-source listening history)
 *   - playlists & playlist_items (hybrid local + online playlists)
 *   - online_cache_index (fast disk cache lookup & metadata)
 *   - kv_state (playback resume state, schema metadata)
 *
 * Credentials (`providers.json`, mode 0600) and human settings (`settings.json`)
 * intentionally stay outside SQLite for security isolation and debuggability.
 */

import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { keyFromLegacyPath, makeLocalKey, makeOnlineKey, parseTrackKey } from '../../shared/track.ts'

export const SCHEMA_VERSION = 1

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS kv_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS track_index (
  track_key TEXT PRIMARY KEY,
  abs_path TEXT NOT NULL UNIQUE,
  root_dir TEXT NOT NULL,
  folder_rel TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  ext TEXT NOT NULL DEFAULT '',
  mtime_ms REAL NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  year INTEGER NOT NULL DEFAULT 0,
  duration_sec REAL NOT NULL DEFAULT 0,
  sample_rate INTEGER NOT NULL DEFAULT 0,
  bitrate INTEGER NOT NULL DEFAULT 0,
  codec TEXT NOT NULL DEFAULT '',
  has_cover INTEGER NOT NULL DEFAULT 0,
  py_full TEXT NOT NULL DEFAULT '',
  py_initials TEXT NOT NULL DEFAULT '',
  first_seen_at INTEGER NOT NULL DEFAULT 0,
  indexed_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_track_index_root ON track_index(root_dir);

CREATE TABLE IF NOT EXISTS track_user_state (
  track_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  like_level INTEGER NOT NULL DEFAULT 0,
  liked_at INTEGER NOT NULL DEFAULT 0,
  lyric_offset_ms INTEGER NOT NULL DEFAULT 0,
  last_position_sec REAL,
  total_plays INTEGER NOT NULL DEFAULT 0,
  total_seconds REAL NOT NULL DEFAULT 0,
  last_played_at INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_state_like ON track_user_state(like_level) WHERE like_level > 0;
CREATE INDEX IF NOT EXISTS idx_user_state_played ON track_user_state(last_played_at DESC) WHERE last_played_at > 0;

CREATE TABLE IF NOT EXISTS daily_stats (
  track_key TEXT NOT NULL,
  day_key TEXT NOT NULL,
  plays INTEGER NOT NULL DEFAULT 0,
  seconds REAL NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (track_key, day_key)
);
CREATE INDEX IF NOT EXISTS idx_daily_stats_day ON daily_stats(day_key);

CREATE TABLE IF NOT EXISTS play_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  track_key TEXT NOT NULL,
  source TEXT NOT NULL,
  played_at INTEGER NOT NULL,
  meta_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_play_history_time ON play_history(played_at DESC);
CREATE INDEX IF NOT EXISTS idx_play_history_key ON play_history(track_key);

CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_items (
  playlist_id TEXT NOT NULL,
  track_key TEXT NOT NULL,
  position INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  meta_json TEXT,
  PRIMARY KEY (playlist_id, track_key),
  FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playlist_items_order ON playlist_items(playlist_id, position);

CREATE TABLE IF NOT EXISTS online_cache_index (
  track_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  track_id TEXT NOT NULL,
  audio_ext TEXT NOT NULL DEFAULT '',
  requested_quality TEXT NOT NULL DEFAULT '',
  actual_quality TEXT NOT NULL DEFAULT '',
  audio_bytes INTEGER NOT NULL DEFAULT 0,
  has_lyric INTEGER NOT NULL DEFAULT 0,
  last_access_ms INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_online_cache_provider ON online_cache_index(provider, track_id);
CREATE INDEX IF NOT EXISTS idx_online_cache_lru ON online_cache_index(last_access_ms ASC);
`

export interface MusicDatabase {
  readonly file: string
  readonly db: DatabaseSync
  transaction: <T>(fn: () => T) => T
  getKv: <T = unknown>(key: string) => T | null
  setKv: (key: string, value: unknown) => void
  close: () => void
}

function readJsonSafe(file: string): unknown {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function backupLegacyFiles(dir: string, names: string[]): void {
  const backupDir = join(dir, 'backup-v0.11')
  let created = false
  for (const name of names) {
    const src = join(dir, name)
    if (!existsSync(src)) continue
    if (!created) {
      mkdirSync(backupDir, { recursive: true })
      created = true
    }
    const dst = join(backupDir, name)
    if (!existsSync(dst)) {
      try {
        copyFileSync(src, dst)
      } catch {
        // Best-effort backup; never fail startup if copy hits permissions.
      }
    }
  }
}

function migrateLegacyJsonIfNeeded(db: DatabaseSync, dir: string): void {
  const marker = db.prepare('SELECT value_json FROM kv_state WHERE key = ?').get('migrated.v011') as
    | { value_json: string }
    | undefined
  if (marker !== undefined) return

  const legacyFiles = [
    'stats.json',
    'play-counts.json',
    'favorites.json',
    'like-levels.json',
    'playlists.json',
    'playback.json',
  ]
  const anyLegacy = legacyFiles.some((name) => existsSync(join(dir, name)))
  if (anyLegacy) backupLegacyFiles(dir, legacyFiles)

  const now = Date.now()
  db.exec('BEGIN IMMEDIATE')
  try {
    const upsertUserState = db.prepare(`
      INSERT INTO track_user_state (
        track_key, source, like_level, liked_at, lyric_offset_ms, last_position_sec,
        total_plays, total_seconds, last_played_at, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(track_key) DO UPDATE SET
        like_level = MAX(track_user_state.like_level, excluded.like_level),
        liked_at = CASE WHEN excluded.liked_at > 0 AND track_user_state.liked_at = 0 THEN excluded.liked_at ELSE track_user_state.liked_at END,
        lyric_offset_ms = CASE WHEN excluded.lyric_offset_ms != 0 THEN excluded.lyric_offset_ms ELSE track_user_state.lyric_offset_ms END,
        last_position_sec = COALESCE(excluded.last_position_sec, track_user_state.last_position_sec),
        total_plays = MAX(track_user_state.total_plays, excluded.total_plays),
        total_seconds = MAX(track_user_state.total_seconds, excluded.total_seconds),
        last_played_at = MAX(track_user_state.last_played_at, excluded.last_played_at),
        meta_json = COALESCE(excluded.meta_json, track_user_state.meta_json)
    `)

    const upsertDaily = db.prepare(`
      INSERT INTO daily_stats (track_key, day_key, plays, seconds, last_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(track_key, day_key) DO UPDATE SET
        plays = MAX(daily_stats.plays, excluded.plays),
        seconds = MAX(daily_stats.seconds, excluded.seconds),
        last_at = MAX(daily_stats.last_at, excluded.last_at)
    `)

    // 1) stats.json (local)
    const rawStats = readJsonSafe(join(dir, 'stats.json')) as { tracks?: Record<string, Record<string, unknown>> } | null
    if (rawStats && rawStats.tracks && typeof rawStats.tracks === 'object') {
      for (const [absPath, entry] of Object.entries(rawStats.tracks)) {
        if (!absPath || !entry || typeof entry !== 'object') continue
        const key = makeLocalKey(absPath)
        const plays = Math.max(0, Math.trunc(Number(entry.plays) || 0))
        const seconds = Math.max(0, Number(entry.playSeconds) || 0)
        const lastPlayedAt = Math.max(0, Math.trunc(Number(entry.lastPlayedAt) || 0))
        const lastPos =
          entry.lastPositionSec !== null && entry.lastPositionSec !== undefined && Number.isFinite(Number(entry.lastPositionSec))
            ? Math.max(0, Number(entry.lastPositionSec))
            : null
        const offsetMs = Math.max(-60_000, Math.min(60_000, Math.round(Number(entry.lyricOffsetMs) || 0)))
        upsertUserState.run(key, 'local', 0, 0, offsetMs, lastPos, plays, seconds, lastPlayedAt, null)

        if (entry.days && typeof entry.days === 'object') {
          for (const [day, bucket] of Object.entries(entry.days as Record<string, Record<string, unknown>>)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !bucket) continue
            const bp = Math.max(0, Math.trunc(Number(bucket.plays) || 0))
            const bs = Math.max(0, Number(bucket.seconds) || 0)
            const ba = Math.max(0, Math.trunc(Number(bucket.lastAt) || 0))
            if (bp > 0 || bs > 0) upsertDaily.run(key, day, bp, bs, ba)
          }
        }
      }
    }

    // 2) play-counts.json (online)
    const rawPlayCounts = readJsonSafe(join(dir, 'play-counts.json')) as Record<string, Record<string, Record<string, unknown>>> | null
    if (rawPlayCounts && typeof rawPlayCounts === 'object') {
      for (const [provider, table] of Object.entries(rawPlayCounts)) {
        if (!['kugou', 'netease', 'qq'].includes(provider) || !table || typeof table !== 'object') continue
        for (const [id, entry] of Object.entries(table)) {
          if (!id || !entry || typeof entry !== 'object') continue
          const key = makeOnlineKey(provider as 'kugou' | 'netease' | 'qq', id)
          const plays = Math.max(0, Math.trunc(Number(entry.plays) || 0))
          const seconds = Math.max(0, Number(entry.seconds) || 0)
          const lastAt = Math.max(0, Math.trunc(Number(entry.lastAt) || 0))
          const metaJson = entry.meta && typeof entry.meta === 'object' ? JSON.stringify(entry.meta) : null
          if (plays > 0 || seconds > 0 || metaJson !== null) {
            upsertUserState.run(key, provider, 0, 0, 0, null, plays, seconds, lastAt, metaJson)
          }
          if (entry.days && typeof entry.days === 'object') {
            for (const [day, bucket] of Object.entries(entry.days as Record<string, Record<string, unknown>>)) {
              if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !bucket) continue
              const bp = Math.max(0, Math.trunc(Number(bucket.plays) || 0))
              const bs = Math.max(0, Number(bucket.seconds) || 0)
              if (bp > 0 || bs > 0) upsertDaily.run(key, day, bp, bs, lastAt)
            }
          }
        }
      }
    }

    // 3) favorites.json (local boolean -> like_level = 1)
    const rawFavs = readJsonSafe(join(dir, 'favorites.json')) as { favorites?: Record<string, unknown> } | Record<string, unknown> | null
    if (rawFavs && typeof rawFavs === 'object') {
      const favMap =
        'favorites' in rawFavs && rawFavs.favorites && typeof rawFavs.favorites === 'object'
          ? (rawFavs.favorites as Record<string, unknown>)
          : (rawFavs as Record<string, unknown>)
      for (const [absPath, ts] of Object.entries(favMap)) {
        if (!absPath || absPath === 'version') continue
        const key = makeLocalKey(absPath)
        const likedAt = Math.max(0, Math.trunc(Number(ts) || now))
        upsertUserState.run(key, 'local', 1, likedAt, 0, null, 0, 0, 0, null)
      }
    }

    // 4) like-levels.json (online 1..3)
    const rawLevels = readJsonSafe(join(dir, 'like-levels.json')) as Record<string, Record<string, unknown>> | null
    if (rawLevels && typeof rawLevels === 'object') {
      for (const [provider, table] of Object.entries(rawLevels)) {
        if (!['kugou', 'netease', 'qq'].includes(provider) || !table || typeof table !== 'object') continue
        for (const [id, rawLevel] of Object.entries(table)) {
          const level = Math.max(0, Math.min(3, Math.trunc(Number(rawLevel) || 0)))
          if (!id || level <= 0) continue
          const key = makeOnlineKey(provider as 'kugou' | 'netease' | 'qq', id)
          upsertUserState.run(key, provider, level, now, 0, null, 0, 0, 0, null)
        }
      }
    }

    // 5) playlists.json (hybrid-ready playlists)
    const rawPlaylists = readJsonSafe(join(dir, 'playlists.json')) as { playlists?: Array<Record<string, unknown>> } | null
    if (rawPlaylists && Array.isArray(rawPlaylists.playlists)) {
      const insertPl = db.prepare(`
        INSERT OR IGNORE INTO playlists (id, name, description, cover_url, created_at, updated_at)
        VALUES (?, ?, '', '', ?, ?)
      `)
      const insertItem = db.prepare(`
        INSERT OR IGNORE INTO playlist_items (playlist_id, track_key, position, added_at, meta_json)
        VALUES (?, ?, ?, ?, NULL)
      `)
      for (const pl of rawPlaylists.playlists) {
        if (!pl || typeof pl !== 'object') continue
        const id = typeof pl.id === 'string' && pl.id !== '' ? pl.id : randomUUID()
        const name = typeof pl.name === 'string' && pl.name.trim() !== '' ? pl.name.trim().slice(0, 80) : '新建播放列表'
        const createdAt = Number.isFinite(Number(pl.createdAt)) ? Math.trunc(Number(pl.createdAt)) : now
        const updatedAt = Number.isFinite(Number(pl.updatedAt)) ? Math.trunc(Number(pl.updatedAt)) : now
        insertPl.run(id, name, createdAt, updatedAt)
        if (Array.isArray(pl.trackPaths)) {
          let pos = 0
          for (const rawPath of pl.trackPaths) {
            if (typeof rawPath !== 'string' || rawPath === '') continue
            const key = keyFromLegacyPath(rawPath)
            insertItem.run(id, key, pos, createdAt)
            pos += 1
          }
        }
      }
    }

    // 6) playback.json -> kv_state['playback']
    const rawPlayback = readJsonSafe(join(dir, 'playback.json')) as Record<string, unknown> | null
    if (rawPlayback && typeof rawPlayback === 'object' && Array.isArray(rawPlayback.queue)) {
      const queue: string[] = []
      const meta: Record<string, unknown> = {}
      const onlineMeta =
        rawPlayback.onlineMeta && typeof rawPlayback.onlineMeta === 'object'
          ? (rawPlayback.onlineMeta as Record<string, Record<string, unknown>>)
          : {}
      for (const rawPath of rawPlayback.queue) {
        if (typeof rawPath !== 'string' || rawPath === '') continue
        const parsed = parseTrackKey(rawPath)
        if (!parsed) continue
        queue.push(parsed.key)
        if (parsed.source !== 'local' && onlineMeta[rawPath]) {
          const m = onlineMeta[rawPath]
          meta[parsed.key] = {
            key: parsed.key,
            source: parsed.source,
            providerId: parsed.id,
            title: String(m.title || parsed.id),
            artist: String(m.artist || ''),
            album: String(m.album || ''),
            coverUrl: String(m.coverUrl || ''),
            durationSec: Number(m.durationSec) || 0,
          }
        }
      }
      const migratedPlayback = {
        queue,
        index: Number.isFinite(Number(rawPlayback.index)) ? Math.trunc(Number(rawPlayback.index)) : -1,
        positionSec: Math.max(0, Number(rawPlayback.positionSec) || 0),
        durationSec: Math.max(0, Number(rawPlayback.durationSec) || 0),
        loop: rawPlayback.loop === 'one' || rawPlayback.loop === 'all' || rawPlayback.loop === 'none' ? rawPlayback.loop : 'all',
        order: rawPlayback.order === 'random' ? 'random' : 'list',
        updatedAt: Math.trunc(Number(rawPlayback.updatedAt) || now),
        meta,
      }
      db.prepare('INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)').run(
        'playback',
        JSON.stringify(migratedPlayback),
        now,
      )
    }

    db.prepare('INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)').run(
      'schema_version',
      String(SCHEMA_VERSION),
      now,
    )
    db.prepare('INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)').run(
      'migrated.v011',
      JSON.stringify({ at: now, hadLegacy: anyLegacy }),
      now,
    )
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function createMusicDatabase(options: { dir: string }): MusicDatabase {
  mkdirSync(options.dir, { recursive: true })
  const file = join(options.dir, 'music.db')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA synchronous = NORMAL;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec('PRAGMA busy_timeout = 5000;')
  db.exec(SCHEMA_SQL)

  migrateLegacyJsonIfNeeded(db, options.dir)

  let txDepth = 0

  function transaction<T>(fn: () => T): T {
    if (txDepth > 0) {
      const sp = `sp_${txDepth}`
      txDepth += 1
      db.exec(`SAVEPOINT ${sp}`)
      try {
        const result = fn()
        db.exec(`RELEASE SAVEPOINT ${sp}`)
        return result
      } catch (err) {
        db.exec(`ROLLBACK TO SAVEPOINT ${sp}`)
        db.exec(`RELEASE SAVEPOINT ${sp}`)
        throw err
      } finally {
        txDepth -= 1
      }
    }
    txDepth += 1
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    } finally {
      txDepth -= 1
    }
  }

  const getKvStmt = db.prepare('SELECT value_json FROM kv_state WHERE key = ?')
  const setKvStmt = db.prepare('INSERT OR REPLACE INTO kv_state (key, value_json, updated_at) VALUES (?, ?, ?)')

  return {
    file,
    db,
    transaction,
    getKv<T = unknown>(key: string): T | null {
      const row = getKvStmt.get(key as SQLInputValue) as { value_json: string } | undefined
      if (!row) return null
      try {
        return JSON.parse(row.value_json) as T
      } catch {
        return null
      }
    },
    setKv(key: string, value: unknown): void {
      setKvStmt.run(key, JSON.stringify(value), Date.now())
    },
    close() {
      try {
        db.close()
      } catch {
        // Already closed.
      }
    },
  }
}
