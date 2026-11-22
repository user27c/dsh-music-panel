import { copyFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { pinyin } from 'pinyin-pro'
import { extensionOf, isAllowedName } from '../../shared/config.ts'
import { makeLocalKey } from '../../shared/track.ts'
import type { MusicConfig, TrashItem, UnifiedTrack } from '../../shared/types.ts'
import type { MusicDatabase } from '../storage/db.ts'
import { readTrackMeta } from '../media/meta.js'
import type { UserStateService } from './user-state.ts'

/** Raised cap (50,000 tracks) now that metadata lives in SQLite instead of volatile RAM. */
const MAX_TRACKS = 50_000
const SCAN_TTL_MS = 30_000
const CONCURRENCY = 6
const SKIP_DIRS = new Set(['node_modules', 'System Volume Information', '$RECYCLE.BIN', '@eaDir'])

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) || 1 }, async () => {
    for (;;) {
      const idx = cursor
      cursor += 1
      if (idx >= items.length) return
      out[idx] = await fn(items[idx]!, idx)
    }
  })
  await Promise.all(workers)
  return out
}

async function walk(
  dir: string,
  depth: number,
  extensions: readonly string[],
  out: string[],
  warnings: string[],
): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'readdir failed'
    warnings.push(`${dir}: ${code}`)
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_TRACKS) return
    const name = entry.name
    if (name.startsWith('.')) continue
    const full = join(dir, name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue
      if (depth > 0) await walk(full, depth - 1, extensions, out, warnings)
      continue
    }
    if (!entry.isFile()) continue
    if (!isAllowedName(name, extensions)) continue
    out.push(full)
  }
}

function fallbackTitle(name: string): string {
  const base = basename(name)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

const searchKeyCache = new Map<string, { py: string; pyf: string }>()
function searchKeysOf(text: string): { py: string; pyf: string } {
  const key = String(text || '')
  if (key === '') return { py: '', pyf: '' }
  const hit = searchKeyCache.get(key)
  if (hit) return hit
  let py = ''
  let pyf = ''
  try {
    py = pinyin(key, { toneType: 'none', type: 'array' }).join('').toLowerCase()
    pyf = pinyin(key, { pattern: 'first', toneType: 'none', type: 'array' }).join('').toLowerCase()
  } catch {
    // Ignore unsupported unicode characters.
  }
  const value = { py, pyf }
  if (searchKeyCache.size > 20_000) {
    const oldest = searchKeyCache.keys().next().value
    if (oldest !== undefined) searchKeyCache.delete(oldest)
  }
  searchKeyCache.set(key, value)
  return value
}

export interface LibraryScanResult {
  tracks: UnifiedTrack[]
  roots: string[]
  warnings: string[]
  truncated: boolean
  empty: boolean
  cached: boolean
  scannedAt: number
}

export interface LibraryService {
  scan: (options?: { refresh?: boolean }) => Promise<LibraryScanResult>
  /** Incrementally re-read metadata for one modified file without clearing the whole library. */
  refreshTrack: (absPath: string) => Promise<UnifiedTrack | null>
  /** Remove one deleted/trashed file from the SQLite index without full rescan. */
  removeFromIndex: (absPath: string) => void
  /** Force next scan to re-walk directories (still reusing unchanged mtime+size rows in SQLite). */
  invalidateWalkCache: () => void
  /** Clear every indexed row (used when roots change). */
  clear: () => void
  listTrash: () => Promise<TrashItem[]>
  moveToTrash: (absPaths: string[]) => Promise<{ moved: string[]; failed: Array<{ path: string; error: string }>; trashDir: string }>
  restoreFromTrash: (trashName: string, targetDir?: string) => Promise<{ ok: boolean; restoredPath?: string; error?: string }>
  emptyTrash: (trashName?: string) => Promise<number>
}

export function createLibraryService(options: {
  getSettings: () => Promise<MusicConfig>
  musicDb: MusicDatabase
  userState: UserStateService
  dataDir: string
}): LibraryService {
  const { getSettings, musicDb, userState, dataDir } = options
  const { db, transaction } = musicDb
  const trashDir = join(dataDir, 'trash')
  let lastScanAt = 0
  let lastSignature = ''

  const selectAllByRoots = db.prepare('SELECT * FROM track_index ORDER BY abs_path ASC')
  const selectByPath = db.prepare('SELECT * FROM track_index WHERE abs_path = ?')
  const upsertIndex = db.prepare(`
    INSERT INTO track_index (
      track_key, abs_path, root_dir, folder_rel, name, ext, mtime_ms, size_bytes,
      title, artist, album, year, duration_sec, sample_rate, bitrate, codec,
      has_cover, py_full, py_initials, first_seen_at, indexed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(track_key) DO UPDATE SET
      root_dir = excluded.root_dir,
      folder_rel = excluded.folder_rel,
      name = excluded.name,
      ext = excluded.ext,
      mtime_ms = excluded.mtime_ms,
      size_bytes = excluded.size_bytes,
      title = excluded.title,
      artist = excluded.artist,
      album = excluded.album,
      year = excluded.year,
      duration_sec = excluded.duration_sec,
      sample_rate = excluded.sample_rate,
      bitrate = excluded.bitrate,
      codec = excluded.codec,
      has_cover = excluded.has_cover,
      py_full = excluded.py_full,
      py_initials = excluded.py_initials,
      indexed_at = excluded.indexed_at
  `)

  function rowToTrack(row: Record<string, unknown>, stateMap: ReturnType<UserStateService['getAllStatesMap']>): UnifiedTrack {
    const key = String(row.track_key)
    const st = stateMap.get(key)
    return {
      key,
      path: String(row.abs_path),
      source: 'local',
      absPath: String(row.abs_path),
      folder: String(row.folder_rel || ''),
      name: String(row.name || ''),
      ext: String(row.ext || ''),
      size: Number(row.size_bytes) || 0,
      mtime: Number(row.mtime_ms) || 0,
      title: String(row.title || ''),
      artist: String(row.artist || ''),
      album: String(row.album || ''),
      year: Number(row.year) || 0,
      durationSec: Number(row.duration_sec) || 0,
      hasCover: Number(row.has_cover) === 1,
      quality: {
        codec: String(row.codec || ''),
        bitrate: Number(row.bitrate) || 0,
        sampleRate: Number(row.sample_rate) || 0,
      },
      likeLevel: st?.likeLevel ?? 0,
      plays: st?.plays ?? 0,
      playSeconds: st?.playSeconds ?? 0,
      lastPlayedAt: st?.lastPlayedAt ?? 0,
      addedAt: Number(row.first_seen_at) || Number(row.mtime_ms) || 0,
      py: String(row.py_full || ''),
      pyf: String(row.py_initials || ''),
    }
  }

  function loadTracksFromDb(allowedRoots: Set<string>): UnifiedTrack[] {
    const rows = selectAllByRoots.all() as Record<string, unknown>[]
    const stateMap = userState.getAllStatesMap()
    const out: UnifiedTrack[] = []
    for (const row of rows) {
      if (allowedRoots.size > 0 && !allowedRoots.has(String(row.root_dir))) continue
      out.push(rowToTrack(row, stateMap))
    }
    out.sort((a, b) => a.path.localeCompare(b.path, 'zh'))
    return out
  }

  async function indexOneFile(file: string, root: string, forceMeta = false): Promise<void> {
    let info
    try {
      info = await stat(file)
    } catch {
      return
    }
    const existing = selectByPath.get(file) as Record<string, unknown> | undefined
    if (
      !forceMeta &&
      existing &&
      Number(existing.mtime_ms) === info.mtimeMs &&
      Number(existing.size_bytes) === info.size &&
      String(existing.root_dir) === root
    ) {
      return
    }
    const meta = await readTrackMeta(file)
    const title = meta.title !== '' ? meta.title : fallbackTitle(file)
    const keys = searchKeysOf([title, meta.artist, meta.album].filter(Boolean).join(' '))
    const now = Date.now()
    upsertIndex.run(
      makeLocalKey(file),
      file,
      root,
      relative(root, resolve(file, '..')),
      basename(file),
      extensionOf(file),
      info.mtimeMs,
      info.size,
      title,
      meta.artist,
      meta.album,
      meta.year,
      meta.durationSec,
      meta.sampleRate,
      meta.bitrate,
      meta.codec,
      meta.hasCover ? 1 : 0,
      keys.py,
      keys.pyf,
      existing ? Number(existing.first_seen_at) || now : now,
      now,
    )
  }

  return {
    async scan(opts = {}) {
      const settings = await getSettings()
      const refresh = opts.refresh === true
      const startedAt = Date.now()
      const resolvedRoots = settings.roots.map((r) => resolve(r))
      const sig = `${resolvedRoots.join('\0')}|${settings.depth}|${settings.extensions.join(',')}`
      const rootSet = new Set(resolvedRoots)

      if (resolvedRoots.length === 0) {
        return {
          tracks: [],
          roots: [],
          warnings: [],
          truncated: false,
          empty: true,
          cached: true,
          scannedAt: startedAt,
        }
      }

      // Fast warm path: reuse SQLite index directly if within TTL.
      if (!refresh && sig === lastSignature && Date.now() - lastScanAt < SCAN_TTL_MS) {
        return {
          tracks: loadTracksFromDb(rootSet),
          roots: resolvedRoots,
          warnings: [],
          truncated: false,
          empty: false,
          cached: true,
          scannedAt: startedAt,
        }
      }

      const warnings: string[] = []
      const seenFiles = new Set<string>()
      let truncated = false
      const pairs: Array<{ file: string; root: string }> = []

      for (const abs of resolvedRoots) {
        try {
          const info = await stat(abs)
          if (!info.isDirectory()) {
            warnings.push(`${abs}: not a directory`)
            continue
          }
        } catch {
          warnings.push(`${abs}: missing`)
          continue
        }
        const files: string[] = []
        await walk(abs, settings.depth, settings.extensions, files, warnings)
        if (files.length >= MAX_TRACKS) truncated = true
        for (const f of files) {
          if (!seenFiles.has(f)) {
            seenFiles.add(f)
            pairs.push({ file: f, root: abs })
          }
        }
      }

      await mapLimit(pairs, CONCURRENCY, ({ file, root }) => indexOneFile(file, root, false))

      // Prune deleted files or tracks outside current roots in one transaction.
      transaction(() => {
        const indexedRows = db.prepare('SELECT track_key, abs_path FROM track_index').all() as Array<{
          track_key: string
          abs_path: string
        }>
        const del = db.prepare('DELETE FROM track_index WHERE track_key = ?')
        for (const row of indexedRows) {
          if (!seenFiles.has(row.abs_path)) del.run(row.track_key)
        }
      })

      lastScanAt = Date.now()
      lastSignature = sig
      return {
        tracks: loadTracksFromDb(rootSet),
        roots: resolvedRoots,
        warnings,
        truncated,
        empty: false,
        cached: false,
        scannedAt: startedAt,
      }
    },

    async refreshTrack(absPath) {
      const existing = selectByPath.get(absPath) as Record<string, unknown> | undefined
      const settings = await getSettings()
      const root =
        (existing?.root_dir as string) ||
        settings.roots.map((r) => resolve(r)).find((r) => absPath.startsWith(r)) ||
        resolve(absPath, '..')
      await indexOneFile(absPath, root, true)
      const updated = selectByPath.get(absPath) as Record<string, unknown> | undefined
      if (!updated) return null
      return rowToTrack(updated, userState.getAllStatesMap())
    },

    removeFromIndex(absPath) {
      db.prepare('DELETE FROM track_index WHERE abs_path = ?').run(absPath)
    },

    invalidateWalkCache() {
      lastScanAt = 0
    },

    clear() {
      lastScanAt = 0
      lastSignature = ''
      db.prepare('DELETE FROM track_index').run()
    },

    async listTrash() {
      const items: TrashItem[] = []
      const manifest = musicDb.getKv<Record<string, { originalPath: string; trashedAt: number }>>('trash.manifest') ?? {}
      let entries
      try {
        entries = await readdir(trashDir, { withFileTypes: true })
      } catch {
        return items
      }
      for (const e of entries) {
        if (!e.isFile()) continue
        const full = join(trashDir, e.name)
        try {
          const info = await stat(full)
          const meta = manifest[e.name]
          const stripped = e.name.replace(/^[a-z0-9]+-[a-z0-9]+-/, '')
          items.push({
            name: e.name,
            originalName: stripped || e.name,
            size: info.size,
            trashedAt: meta?.trashedAt || Math.trunc(info.mtimeMs),
            originalPath: meta?.originalPath,
          })
        } catch {
          // File vanished.
        }
      }
      items.sort((a, b) => b.trashedAt - a.trashedAt)
      return items
    },

    async moveToTrash(absPaths) {
      const moved: string[] = []
      const failed: Array<{ path: string; error: string }> = []
      const manifest = musicDb.getKv<Record<string, { originalPath: string; trashedAt: number }>>('trash.manifest') ?? {}
      for (const file of absPaths) {
        try {
          const info = await stat(file)
          if (!info.isFile()) {
            failed.push({ path: file, error: '不是文件' })
            continue
          }
          await mkdir(trashDir, { recursive: true })
          const trashName = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${basename(file)}`
          const target = join(trashDir, trashName)
          try {
            await rename(file, target)
          } catch {
            await copyFile(file, target)
            await unlink(file) // Danger: only unlinks original after verified copy into plugin trash.
          }
          manifest[trashName] = { originalPath: file, trashedAt: Date.now() }
          db.prepare('DELETE FROM track_index WHERE abs_path = ?').run(file)
          moved.push(file)
        } catch (error) {
          failed.push({ path: file, error: error instanceof Error ? error.message : '移动失败' })
        }
      }
      if (moved.length > 0) musicDb.setKv('trash.manifest', manifest)
      return { moved, failed, trashDir }
    },

    async restoreFromTrash(trashName, targetDir) {
      const safeName = basename(trashName)
      if (!safeName || safeName !== trashName) return { ok: false, error: '非法文件名' }
      const src = join(trashDir, safeName)
      const manifest = musicDb.getKv<Record<string, { originalPath: string; trashedAt: number }>>('trash.manifest') ?? {}
      const recorded = manifest[safeName]?.originalPath
      const settings = await getSettings()
      const fallbackDir = targetDir || (settings.roots[0] ? resolve(settings.roots[0]) : '')
      const dest = recorded || (fallbackDir ? join(fallbackDir, safeName.replace(/^[a-z0-9]+-[a-z0-9]+-/, '')) : '')
      if (!dest) return { ok: false, error: '无法确定恢复目标目录（请先配置本地音乐目录）' }
      try {
        await mkdir(resolve(dest, '..'), { recursive: true })
        try {
          await rename(src, dest)
        } catch {
          await copyFile(src, dest)
          await unlink(src) // Danger: removes trashed copy only after verified restore.
        }
        delete manifest[safeName]
        musicDb.setKv('trash.manifest', manifest)
        await this.refreshTrack(dest)
        return { ok: true, restoredPath: dest }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : '恢复失败' }
      }
    },

    async emptyTrash(trashName) {
      const manifest = musicDb.getKv<Record<string, { originalPath: string; trashedAt: number }>>('trash.manifest') ?? {}
      let removed = 0
      if (trashName) {
        const safeName = basename(trashName)
        if (!safeName || safeName !== trashName) return 0
        try {
          await unlink(join(trashDir, safeName)) // Danger: explicit user-confirmed deletion from plugin trash.
          delete manifest[safeName]
          musicDb.setKv('trash.manifest', manifest)
          return 1
        } catch {
          return 0
        }
      }
      let entries
      try {
        entries = await readdir(trashDir, { withFileTypes: true })
      } catch {
        return 0
      }
      for (const e of entries) {
        if (!e.isFile()) continue
        try {
          await unlink(join(trashDir, e.name)) // Danger: explicit user-confirmed empty trash.
          delete manifest[e.name]
          removed += 1
        } catch {
          // Ignore locked files.
        }
      }
      musicDb.setKv('trash.manifest', manifest)
      return removed
    },
  }
}
