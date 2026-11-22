import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeOnlineKey } from '../../shared/track.ts'
import type { CacheSongItem, CacheStats, OnlineProvider } from '../../shared/types.ts'
import type { MusicDatabase } from '../storage/db.ts'
import type { SseHub } from '../http/sse.ts'

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024 * 1024

const EXT_BY_TYPE: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
}
const KNOWN_EXTS = ['flac', 'wav', 'ogg', 'opus', 'm4a', 'aac', 'mp3', 'audio']
const QUALITY_RANK: Record<string, number> = { standard: 1, high: 2, lossless: 3 }
let tempSeq = 0

function safeId(value: unknown): string {
  return String(value ?? '').replace(/[^a-zA-Z0-9_-]/g, '')
}

function extOf(contentType: string): string {
  const type = String(contentType || '').split(';')[0]?.trim().toLowerCase() || ''
  return EXT_BY_TYPE[type] || 'audio'
}

function typeOfExt(ext: string): string {
  for (const [type, value] of Object.entries(EXT_BY_TYPE)) {
    if (value === ext) return type
  }
  return 'audio/mpeg'
}

export interface CachedAudioEntry {
  file: string
  size: number
  mtimeMs: number
  contentType: string
  ext: string
}

export interface CacheSink {
  write: (chunk: Uint8Array) => void
  finish: () => Promise<void>
  abort: () => Promise<void>
}

export interface OnlineCacheService {
  readonly root: string
  lookup: (provider: OnlineProvider, id: string, wantedQuality?: string) => Promise<CachedAudioEntry | null>
  store: (
    provider: OnlineProvider,
    id: string,
    buffer: Buffer,
    contentType?: string,
    meta?: { requestedQuality?: string; actualQuality?: string } | null,
  ) => Promise<CachedAudioEntry | null>
  createSink: (
    provider: OnlineProvider,
    id: string,
    contentType: string,
    total: number,
    meta?: { requestedQuality?: string; actualQuality?: string } | null,
  ) => Promise<CacheSink | null>
  progress: (provider: OnlineProvider, id: string) => { bytes: number; total: number } | null
  batchStatus: (provider: OnlineProvider, ids: string[], wantedQuality?: string) => Promise<{
    cached: Record<string, boolean>
    progress: Record<string, { bytes: number; total: number }>
  }>
  stats: () => Promise<CacheStats>
  listSongs: () => Promise<CacheSongItem[]>
  removeSong: (provider: OnlineProvider, id: string) => Promise<number>
  clear: () => Promise<number>
  open: (cached: CachedAudioEntry, options?: { start?: number; end?: number }) => ReturnType<typeof createReadStream>
  readMeta: <T = Record<string, unknown>>(provider: OnlineProvider, id: string, kind: 'lyric' | 'info') => Promise<T | null>
  writeMeta: (provider: OnlineProvider, id: string, kind: 'lyric' | 'info', value: unknown) => Promise<string | null>
  readAsset: (key: string) => Promise<{ file: string; size: number; mtimeMs: number; contentType: string } | null>
  writeAsset: (key: string, buffer: Buffer, ext?: string) => Promise<string | null>
  syncIndexFromDisk: () => Promise<void>
}

export function createOnlineCacheService(options: {
  dir: string
  maxBytes?: number
  musicDb?: MusicDatabase
  sse?: SseHub
}): OnlineCacheService {
  const root = join(options.dir, 'cache', 'online')
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : DEFAULT_MAX_BYTES
  const db = options.musicDb?.db
  const sse = options.sse
  const active = new Map<string, { bytes: number; total: number; lastEmitAt: number }>()

  function entryPath(provider: string, id: string, ext = 'audio'): string | null {
    const sp = safeId(provider)
    const sid = safeId(id)
    if (!sp || !sid) return null
    return join(root, sp, `${sid}.${ext}`)
  }

  function upsertCacheRow(
    provider: OnlineProvider,
    id: string,
    patch: {
      audioExt?: string
      requestedQuality?: string
      actualQuality?: string
      audioBytes?: number
      hasLyric?: boolean
      meta?: unknown
    },
  ): void {
    if (!db) return
    const key = makeOnlineKey(provider, id)
    const prev = db.prepare('SELECT * FROM online_cache_index WHERE track_key = ?').get(key) as
      | Record<string, unknown>
      | undefined
    const metaJson =
      patch.meta !== undefined
        ? JSON.stringify(patch.meta)
        : (prev?.meta_json as string | null) ?? null
    db.prepare(`
      INSERT INTO online_cache_index (
        track_key, provider, track_id, audio_ext, requested_quality, actual_quality,
        audio_bytes, has_lyric, last_access_ms, meta_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(track_key) DO UPDATE SET
        audio_ext = CASE WHEN excluded.audio_ext != '' THEN excluded.audio_ext ELSE online_cache_index.audio_ext END,
        requested_quality = CASE WHEN excluded.requested_quality != '' THEN excluded.requested_quality ELSE online_cache_index.requested_quality END,
        actual_quality = CASE WHEN excluded.actual_quality != '' THEN excluded.actual_quality ELSE online_cache_index.actual_quality END,
        audio_bytes = CASE WHEN excluded.audio_bytes > 0 THEN excluded.audio_bytes ELSE online_cache_index.audio_bytes END,
        has_lyric = MAX(online_cache_index.has_lyric, excluded.has_lyric),
        last_access_ms = excluded.last_access_ms,
        meta_json = COALESCE(excluded.meta_json, online_cache_index.meta_json)
    `).run(
      key,
      provider,
      id,
      patch.audioExt ?? (prev?.audio_ext as string) ?? '',
      patch.requestedQuality ?? (prev?.requested_quality as string) ?? '',
      patch.actualQuality ?? (prev?.actual_quality as string) ?? '',
      patch.audioBytes ?? Number(prev?.audio_bytes ?? 0),
      patch.hasLyric ? 1 : Number(prev?.has_lyric ?? 0),
      Date.now(),
      metaJson,
    )
  }

  async function readMeta<T = Record<string, unknown>>(
    provider: OnlineProvider,
    id: string,
    kind: 'lyric' | 'info',
  ): Promise<T | null> {
    const sp = safeId(provider)
    const sid = safeId(id)
    if (!sp || !sid) return null
    try {
      const text = await readFile(join(root, sp, `${sid}.${kind}.json`), 'utf8')
      return JSON.parse(text) as T
    } catch {
      return null
    }
  }

  async function writeMeta(
    provider: OnlineProvider,
    id: string,
    kind: 'lyric' | 'info',
    value: unknown,
  ): Promise<string | null> {
    const sp = safeId(provider)
    const sid = safeId(id)
    if (!sp || !sid || value === undefined) return null
    try {
      await mkdir(join(root, sp), { recursive: true })
      const file = join(root, sp, `${sid}.${kind}.json`)
      await writeFile(file, JSON.stringify(value), 'utf8')
      if (kind === 'lyric') upsertCacheRow(provider, id, { hasLyric: true })
      if (kind === 'info') {
        const v = value as Record<string, unknown>
        upsertCacheRow(provider, id, {
          requestedQuality: typeof v.requestedQuality === 'string' ? v.requestedQuality : undefined,
          actualQuality: typeof v.actualQuality === 'string' ? v.actualQuality : undefined,
          meta: v,
        })
      }
      await prune()
      return file
    } catch {
      return null
    }
  }

  async function lookup(provider: OnlineProvider, id: string, wantedQuality = ''): Promise<CachedAudioEntry | null> {
    let matched: CachedAudioEntry | null = null
    for (const ext of KNOWN_EXTS) {
      const file = entryPath(provider, id, ext)
      if (!file) return null
      try {
        const info = await stat(file)
        if (!info.isFile() || info.size < 1024) continue
        matched = { file, size: info.size, mtimeMs: info.mtimeMs, contentType: typeOfExt(ext), ext }
        break
      } catch {
        // Try next ext.
      }
    }
    if (!matched) return null
    const wantRank = QUALITY_RANK[wantedQuality] || 0
    if (wantRank > 0) {
      const isLosslessExt = matched.ext === 'flac' || matched.ext === 'wav'
      if (!isLosslessExt) {
        const info = await readMeta<{ requestedQuality?: string }>(provider, id, 'info')
        const cachedRank = QUALITY_RANK[info?.requestedQuality || ''] || 0
        if (cachedRank < wantRank) return null
      }
    }
    const now = new Date()
    void utimes(matched.file, now, now).catch(() => {})
    if (db) {
      db.prepare('UPDATE online_cache_index SET last_access_ms = ? WHERE track_key = ?').run(
        Date.now(),
        makeOnlineKey(provider, id),
      )
    }
    return matched
  }

  async function removeOtherAudio(provider: OnlineProvider, id: string, keepExt: string): Promise<void> {
    for (const ext of KNOWN_EXTS) {
      if (ext === keepExt) continue
      const candidate = entryPath(provider, id, ext)
      if (candidate) await unlink(candidate).catch(() => {})
    }
  }

  async function recordQualityMeta(
    provider: OnlineProvider,
    id: string,
    meta: { requestedQuality?: string; actualQuality?: string } | null | undefined,
  ): Promise<void> {
    if (!meta?.requestedQuality) return
    const existing = (await readMeta<Record<string, unknown>>(provider, id, 'info')) || {}
    await writeMeta(provider, id, 'info', {
      ...existing,
      requestedQuality: meta.requestedQuality,
      ...(meta.actualQuality ? { actualQuality: meta.actualQuality } : {}),
    })
  }

  async function listDiskFiles(): Promise<Array<{ file: string; size: number; mtimeMs: number }>> {
    const files: Array<{ file: string; size: number; mtimeMs: number }> = []
    let providers
    try {
      providers = await readdir(root, { withFileTypes: true })
    } catch {
      return files
    }
    for (const p of providers) {
      if (!p.isDirectory()) continue
      let names
      try {
        names = await readdir(join(root, p.name), { withFileTypes: true })
      } catch {
        continue
      }
      for (const name of names) {
        if (!name.isFile() || name.name.endsWith('.tmp')) continue
        const file = join(root, p.name, name.name)
        try {
          const info = await stat(file)
          files.push({ file, size: info.size, mtimeMs: info.mtimeMs })
        } catch {
          // File vanished.
        }
      }
    }
    return files
  }

  async function prune(): Promise<void> {
    const files = await listDiskFiles()
    let total = files.reduce((sum, item) => sum + item.size, 0)
    if (total <= maxBytes) return
    files.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const item of files) {
      if (total <= maxBytes * 0.9) break
      try {
        await unlink(item.file) // Danger: LRU eviction of cached online media only.
        total -= item.size
      } catch {
        // Ignore locked file.
      }
    }
  }

  return {
    root,
    lookup,

    async store(provider, id, buffer, contentType = 'audio/mpeg', meta = null) {
      if (!Buffer.isBuffer(buffer) || buffer.length < 1024) return null
      const ext = extOf(contentType)
      const file = entryPath(provider, id, ext)
      if (!file) return null
      try {
        await mkdir(join(root, safeId(provider)), { recursive: true })
        tempSeq += 1
        const temp = `${file}.${process.pid}.${Date.now()}.${tempSeq}.tmp`
        await writeFile(temp, buffer)
        await rename(temp, file)
        await removeOtherAudio(provider, id, ext)
        await recordQualityMeta(provider, id, meta)
        upsertCacheRow(provider, id, {
          audioExt: ext,
          audioBytes: buffer.length,
          requestedQuality: meta?.requestedQuality,
          actualQuality: meta?.actualQuality,
        })
        await prune()
        sse?.broadcast({
          type: 'cache.ready',
          trackKey: makeOnlineKey(provider, id),
          provider,
          id,
          size: buffer.length,
          quality: meta?.actualQuality || meta?.requestedQuality,
        })
        return { file, size: buffer.length, mtimeMs: Date.now(), contentType, ext }
      } catch {
        return null
      }
    },

    async createSink(provider, id, contentType, total, meta = null) {
      const ext = extOf(contentType)
      const file = entryPath(provider, id, ext)
      if (!file) return null
      try {
        await mkdir(join(root, safeId(provider)), { recursive: true })
      } catch {
        return null
      }
      tempSeq += 1
      const temp = `${file}.${process.pid}.${Date.now()}.${tempSeq}.tmp`
      const key = `${safeId(provider)}:${safeId(id)}`
      let stream
      let failed = false
      try {
        stream = createWriteStream(temp)
      } catch {
        return null
      }
      stream.on('error', () => {
        failed = true
      })
      const entry = { bytes: 0, total: Number(total) || 0, lastEmitAt: 0 }
      active.set(key, entry)
      let finished = false
      return {
        write(chunk) {
          if (finished || failed) return
          try {
            stream.write(chunk)
            entry.bytes += chunk.length
            const now = Date.now()
            if (sse && entry.total > 0 && now - entry.lastEmitAt >= 250) {
              entry.lastEmitAt = now
              sse.broadcast({
                type: 'cache.progress',
                trackKey: makeOnlineKey(provider, id),
                provider,
                id,
                bytes: entry.bytes,
                total: entry.total,
              })
            }
          } catch {
            failed = true
          }
        },
        async finish() {
          if (finished) return
          finished = true
          try {
            await new Promise<void>((resolveDone) => {
              let settled = false
              const done = () => {
                if (settled) return
                settled = true
                resolveDone()
              }
              stream.once('finish', done)
              stream.once('error', done)
              stream.once('close', done)
              if (stream.writableEnded || stream.destroyed) done()
              else stream.end()
              setTimeout(done, 3000)
            })
            if (!failed && entry.bytes >= 1024) {
              await rename(temp, file)
              await removeOtherAudio(provider, id, ext)
              await recordQualityMeta(provider, id, meta)
              upsertCacheRow(provider, id, {
                audioExt: ext,
                audioBytes: entry.bytes,
                requestedQuality: meta?.requestedQuality,
                actualQuality: meta?.actualQuality,
              })
              await prune()
              sse?.broadcast({
                type: 'cache.ready',
                trackKey: makeOnlineKey(provider, id),
                provider,
                id,
                size: entry.bytes,
                quality: meta?.actualQuality || meta?.requestedQuality,
              })
            } else {
              await unlink(temp).catch(() => {})
            }
          } catch {
            await unlink(temp).catch(() => {})
          }
          if (active.get(key) === entry) active.delete(key)
        },
        async abort() {
          if (finished) return
          finished = true
          try {
            await new Promise<void>((resolveDone) => {
              let settled = false
              const done = () => {
                if (settled) return
                settled = true
                resolveDone()
              }
              stream.once('close', done)
              stream.once('error', done)
              stream.destroy()
              setTimeout(done, 1000)
            })
          } catch {
            // Ignore.
          }
          await unlink(temp).catch(() => {})
          if (active.get(key) === entry) active.delete(key)
        },
      }
    },

    progress(provider, id) {
      const e = active.get(`${safeId(provider)}:${safeId(id)}`)
      return e ? { bytes: e.bytes, total: e.total } : null
    },

    async batchStatus(provider, ids, wantedQuality = '') {
      const cached: Record<string, boolean> = {}
      const progress: Record<string, { bytes: number; total: number }> = {}
      const wantRank = QUALITY_RANK[wantedQuality] || 0

      if (db && ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',')
        const rows = db
          .prepare(
            `SELECT track_id, audio_ext, requested_quality, audio_bytes FROM online_cache_index WHERE provider = ? AND track_id IN (${placeholders})`,
          )
          .all(provider, ...ids) as Array<{
          track_id: string
          audio_ext: string
          requested_quality: string
          audio_bytes: number
        }>
        const byId = new Map(rows.map((r) => [r.track_id, r]))
        for (const id of ids) {
          const row = byId.get(id)
          if (row && row.audio_bytes >= 1024) {
            const isLossless = row.audio_ext === 'flac' || row.audio_ext === 'wav'
            const rank = QUALITY_RANK[row.requested_quality] || 0
            cached[id] = wantRank === 0 || isLossless || rank >= wantRank
          } else {
            cached[id] = false
          }
          const live = this.progress(provider, id)
          if (live) progress[id] = live
        }
        return { cached, progress }
      }

      for (const id of ids) {
        cached[id] = (await lookup(provider, id, wantedQuality)) !== null
        const live = this.progress(provider, id)
        if (live) progress[id] = live
      }
      return { cached, progress }
    },

    async stats() {
      const files = await listDiskFiles()
      return {
        files: files.length,
        bytes: files.reduce((sum, item) => sum + item.size, 0),
        maxBytes,
      }
    },

    async listSongs() {
      const songs: CacheSongItem[] = []
      let providers
      try {
        providers = await readdir(root, { withFileTypes: true })
      } catch {
        return songs
      }
      for (const p of providers) {
        if (!p.isDirectory() || p.name === 'assets') continue
        const provider = p.name as OnlineProvider
        let names
        try {
          names = await readdir(join(root, p.name), { withFileTypes: true })
        } catch {
          continue
        }
        const grouped = new Map<string, { size: number; mtime: number; hasAudio: boolean; hasLyric: boolean }>()
        for (const name of names) {
          if (!name.isFile() || name.name.endsWith('.tmp')) continue
          const file = join(root, p.name, name.name)
          let info
          try {
            info = await stat(file)
          } catch {
            continue
          }
          let id = ''
          let isAudio = false
          let isLyric = false
          if (name.name.endsWith('.lyric.json')) {
            id = name.name.slice(0, -'.lyric.json'.length)
            isLyric = true
          } else if (name.name.endsWith('.info.json')) {
            id = name.name.slice(0, -'.info.json'.length)
          } else {
            const dot = name.name.lastIndexOf('.')
            if (dot <= 0) continue
            id = name.name.slice(0, dot)
            isAudio = true
          }
          if (!id) continue
          const cur = grouped.get(id) ?? { size: 0, mtime: 0, hasAudio: false, hasLyric: false }
          cur.size += info.size
          cur.mtime = Math.max(cur.mtime, info.mtimeMs)
          if (isAudio) cur.hasAudio = true
          if (isLyric) cur.hasLyric = true
          grouped.set(id, cur)
        }
        for (const [id, item] of grouped) {
          if (!item.hasAudio) continue
          const meta = await readMeta<Record<string, unknown>>(provider, id, 'info')
          songs.push({
            key: makeOnlineKey(provider, id),
            provider,
            id,
            title: String(meta?.title || id),
            artist: String(meta?.artist || ''),
            album: String(meta?.album || ''),
            coverUrl: String(meta?.coverUrl || ''),
            size: item.size,
            mtime: item.mtime,
            hasLyric: item.hasLyric,
            requestedQuality: typeof meta?.requestedQuality === 'string' ? meta.requestedQuality : undefined,
            actualQuality: typeof meta?.actualQuality === 'string' ? meta.actualQuality : undefined,
          })
        }
      }
      songs.sort((a, b) => b.mtime - a.mtime)
      return songs
    },

    async removeSong(provider, id) {
      const sp = safeId(provider)
      const sid = safeId(id)
      if (!sp || !sid) return 0
      let removed = 0
      for (const ext of KNOWN_EXTS) {
        try {
          await unlink(join(root, sp, `${sid}.${ext}`))
          removed += 1
        } catch {
          // Next ext.
        }
      }
      for (const suffix of ['.lyric.json', '.info.json']) {
        try {
          await unlink(join(root, sp, `${sid}${suffix}`))
          removed += 1
        } catch {
          // Ignore.
        }
      }
      if (db) db.prepare('DELETE FROM online_cache_index WHERE track_key = ?').run(makeOnlineKey(provider, id))
      return removed
    },

    async clear() {
      let removed = 0
      const files = await listDiskFiles()
      for (const item of files) {
        try {
          await unlink(item.file) // Danger: user-triggered cache clear.
          removed += 1
        } catch {
          // Ignore.
        }
      }
      if (db) db.prepare('DELETE FROM online_cache_index').run()
      return removed
    },

    open(cached, opts = {}) {
      return createReadStream(cached.file, opts)
    },

    readMeta,
    writeMeta,

    async readAsset(key) {
      for (const ext of ['jpg', 'jpeg', 'png', 'webp', 'gif']) {
        const file = join(root, 'assets', `${safeId(key)}.${ext}`)
        try {
          const info = await stat(file)
          if (!info.isFile() || info.size < 256) continue
          const ct =
            ext === 'jpg' || ext === 'jpeg'
              ? 'image/jpeg'
              : ext === 'png'
                ? 'image/png'
                : ext === 'webp'
                  ? 'image/webp'
                  : 'image/gif'
          return { file, size: info.size, mtimeMs: info.mtimeMs, contentType: ct }
        } catch {
          // Try next ext.
        }
      }
      return null
    },

    async writeAsset(key, buffer, ext = 'jpg') {
      const sk = safeId(key)
      if (!sk || !Buffer.isBuffer(buffer) || buffer.length < 256) return null
      try {
        await mkdir(join(root, 'assets'), { recursive: true })
        const file = join(root, 'assets', `${sk}.${safeId(ext) || 'jpg'}`)
        await writeFile(file, buffer)
        await prune()
        return file
      } catch {
        return null
      }
    },

    async syncIndexFromDisk() {
      if (!db) return
      const songs = await this.listSongs()
      for (const s of songs) {
        const hit = await lookup(s.provider, s.id)
        if (!hit) continue
        upsertCacheRow(s.provider, s.id, {
          audioExt: hit.ext,
          audioBytes: hit.size,
          hasLyric: s.hasLyric,
          requestedQuality: s.requestedQuality,
          actualQuality: s.actualQuality,
          meta: { title: s.title, artist: s.artist, album: s.album, coverUrl: s.coverUrl },
        })
      }
    },
  }
}
