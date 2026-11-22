import { randomUUID } from 'node:crypto'
import type { TrackKey, TrackMetaSnapshot, UnifiedTrack, UserPlaylist } from '../../shared/types.ts'
import { legacyPathFromKey, parseTrackKey } from '../../shared/track.ts'
import type { MusicDatabase } from '../storage/db.ts'
import type { UserStateService } from './user-state.ts'

const MAX_PLAYLISTS = 200
const MAX_TRACKS = 5_000
const MAX_NAME = 80
const DEFAULT_NAME = '新建歌单'

function cleanName(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_NAME) : ''
}

export interface PlaylistTrackInput {
  key: TrackKey
  meta?: Partial<TrackMetaSnapshot>
}

export interface PlaylistService {
  list: () => UserPlaylist[]
  get: (id: string) => UserPlaylist | null
  create: (name?: string, options?: { description?: string; items?: PlaylistTrackInput[] }) => UserPlaylist | null
  update: (
    id: string,
    patch: {
      name?: string
      description?: string
      add?: Array<string | PlaylistTrackInput>
      remove?: string[]
      reorder?: TrackKey[]
    },
  ) => UserPlaylist | null
  remove: (id: string) => boolean
}

export function createPlaylistService(
  musicDb: MusicDatabase,
  userState: UserStateService,
): PlaylistService {
  const { db, transaction } = musicDb

  const selectIndex = db.prepare('SELECT * FROM track_index WHERE track_key = ?')

  function resolveTracks(playlistId: string): { keys: TrackKey[]; tracks: UnifiedTrack[] } {
    const rows = db
      .prepare('SELECT track_key, added_at, meta_json FROM playlist_items WHERE playlist_id = ? ORDER BY position ASC')
      .all(playlistId) as Array<{ track_key: string; added_at: number; meta_json: string | null }>

    const keys: TrackKey[] = []
    const tracks: UnifiedTrack[] = []
    const states = userState.getAllStatesMap()

    for (const r of rows) {
      const key = r.track_key
      const parsed = parseTrackKey(key)
      if (!parsed) continue
      keys.push(key)
      const st = states.get(key)
      let meta: Partial<TrackMetaSnapshot> = {}
      if (r.meta_json) {
        try {
          meta = JSON.parse(r.meta_json) as Partial<TrackMetaSnapshot>
        } catch {
          meta = {}
        }
      }
      if (parsed.source === 'local') {
        const idx = selectIndex.get(key) as Record<string, unknown> | undefined
        if (idx) {
          tracks.push({
            key,
            path: String(idx.abs_path),
            source: 'local',
            absPath: String(idx.abs_path),
            folder: String(idx.folder_rel || ''),
            name: String(idx.name || ''),
            ext: String(idx.ext || ''),
            size: Number(idx.size_bytes) || 0,
            mtime: Number(idx.mtime_ms) || 0,
            title: String(idx.title || meta.title || idx.name || key),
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
            likeLevel: st?.likeLevel ?? 0,
            plays: st?.plays ?? 0,
            addedAt: r.added_at,
          })
          continue
        }
      }
      const mergedMeta = { ...(st?.meta ?? {}), ...meta }
      tracks.push({
        key,
        path: legacyPathFromKey(key),
        source: parsed.source,
        providerId: parsed.source !== 'local' ? parsed.id : undefined,
        absPath: parsed.source === 'local' ? parsed.absPath : undefined,
        title: mergedMeta.title || (parsed.source !== 'local' ? parsed.id : legacyPathFromKey(key)),
        artist: mergedMeta.artist || '',
        album: mergedMeta.album || '',
        durationSec: Number(mergedMeta.durationSec) || 0,
        coverUrl: mergedMeta.coverUrl || '',
        hasCover: Boolean(mergedMeta.hasCover),
        likeLevel: st?.likeLevel ?? 0,
        plays: st?.plays ?? 0,
        addedAt: r.added_at,
      })
    }
    return { keys, tracks }
  }

  function hydratePlaylist(row: Record<string, unknown>, includeTracks: boolean): UserPlaylist {
    const id = String(row.id)
    const { keys, tracks } = resolveTracks(id)
    const firstCover = tracks.find((t) => t.coverUrl)?.coverUrl || ''
    return {
      id,
      name: String(row.name || DEFAULT_NAME),
      description: String(row.description || ''),
      coverUrl: String(row.cover_url || firstCover),
      trackKeys: keys,
      ...(includeTracks ? { tracks } : {}),
      trackCount: keys.length,
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
    }
  }

  function insertItems(playlistId: string, items: Array<string | PlaylistTrackInput>, now: number): void {
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos, COUNT(*) AS cnt FROM playlist_items WHERE playlist_id = ?')
      .get(playlistId) as { max_pos: number; cnt: number }
    let pos = (maxRow?.max_pos ?? -1) + 1
    let count = maxRow?.cnt ?? 0
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO playlist_items (playlist_id, track_key, position, added_at, meta_json)
      VALUES (?, ?, ?, ?, ?)
    `)
    for (const raw of items) {
      if (count >= MAX_TRACKS) break
      const rawKey = typeof raw === 'string' ? raw : raw?.key
      const parsed = parseTrackKey(String(rawKey ?? ''))
      if (!parsed) continue
      const meta = typeof raw === 'object' && raw?.meta ? JSON.stringify(raw.meta) : null
      const res = stmt.run(playlistId, parsed.key, pos, now, meta)
      if (Number(res.changes) > 0) {
        pos += 1
        count += 1
      }
    }
  }

  return {
    list() {
      const rows = db.prepare('SELECT * FROM playlists ORDER BY updated_at DESC').all() as Record<string, unknown>[]
      return rows.map((row) => hydratePlaylist(row, false))
    },

    get(id) {
      const row = db.prepare('SELECT * FROM playlists WHERE id = ?').get(id) as Record<string, unknown> | undefined
      return row ? hydratePlaylist(row, true) : null
    },

    create(name, options = {}) {
      return transaction(() => {
        const cnt = (db.prepare('SELECT COUNT(*) AS c FROM playlists').get() as { c: number }).c
        if (cnt >= MAX_PLAYLISTS) return null
        const id = randomUUID()
        const now = Date.now()
        const finalName = cleanName(name) || DEFAULT_NAME
        const description = typeof options.description === 'string' ? options.description.trim().slice(0, 300) : ''
        db.prepare("INSERT INTO playlists (id, name, description, cover_url, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?)").run(
          id,
          finalName,
          description,
          now,
          now,
        )
        if (Array.isArray(options.items) && options.items.length > 0) {
          insertItems(id, options.items, now)
        }
        return this.get(id)
      })
    },

    update(id, patch) {
      return transaction(() => {
        const existing = db.prepare('SELECT * FROM playlists WHERE id = ?').get(id) as Record<string, unknown> | undefined
        if (!existing) return null
        const now = Date.now()
        const nextName = patch.name !== undefined ? cleanName(patch.name) || String(existing.name) : String(existing.name)
        const nextDesc =
          typeof patch.description === 'string'
            ? patch.description.trim().slice(0, 300)
            : String(existing.description || '')
        db.prepare('UPDATE playlists SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(
          nextName,
          nextDesc,
          now,
          id,
        )
        if (Array.isArray(patch.add) && patch.add.length > 0) {
          insertItems(id, patch.add, now)
        }
        if (Array.isArray(patch.remove) && patch.remove.length > 0) {
          const del = db.prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND track_key = ?')
          for (const raw of patch.remove) {
            const parsed = parseTrackKey(String(raw ?? ''))
            if (parsed) del.run(id, parsed.key)
          }
        }
        if (Array.isArray(patch.reorder) && patch.reorder.length > 0) {
          const upd = db.prepare('UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND track_key = ?')
          patch.reorder.forEach((raw, idx) => {
            const parsed = parseTrackKey(String(raw ?? ''))
            if (parsed) upd.run(idx, id, parsed.key)
          })
        }
        return this.get(id)
      })
    },

    remove(id) {
      const res = db.prepare('DELETE FROM playlists WHERE id = ?').run(id)
      return Number(res.changes) > 0
    },
  }
}
