import type { IncomingMessage, ServerResponse } from 'node:http'
import { spawn } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { makeLocalKey, parseTrackKey } from '../../shared/track.ts'
import type { SettingsStore } from '../storage/settings.ts'
import type { LibraryService } from '../services/library.ts'
import type { UserStateService } from '../services/user-state.ts'
import type { SseHub } from './sse.ts'
import { readLyricsFor } from '../media/lyrics.js'
import { backupLyrics, serializeLrc, shiftLrc, writeEmbeddedLyrics } from '../media/lyrics-write.js'
import { fetchLyricById, searchLyricCandidates } from '../media/lyrics-search.js'
import { readTags, writeTags } from '../media/tags.js'
import { searchOnline } from '../media/online.js'
import { clearCoverCache } from '../media/meta.js'
import {
  fail,
  readJson,
  resolveTrack,
  sendJson,
  sendLocalCover,
  sendLocalStream,
  validateRoots,
} from './helpers.ts'

export interface LocalRouteDeps {
  settings: SettingsStore
  library: LibraryService
  userState: UserStateService
  sse: SseHub
}

export function createLocalRoutes(deps: LocalRouteDeps) {
  return async function handleLocal(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    method: string,
    params: URLSearchParams,
  ): Promise<boolean> {
    if (pathname === '/config' && method === 'GET') {
      const config = await deps.settings.read()
      sendJson(res, 200, { ok: true, config, home: deps.settings.home, file: deps.settings.file })
      return true
    }

    if (pathname === '/config' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const patch: Record<string, unknown> = {}
      let rootsChanged = false
      if (Array.isArray(body.roots)) {
        const { good, bad } = await validateRoots(body.roots)
        if (bad.length > 0) {
          sendJson(res, 400, { ok: false, error: { code: 'BAD_ROOT', message: '目录不存在或不是文件夹' }, bad })
          return true
        }
        patch.roots = good
        rootsChanged = true
      }
      if (body.depth !== undefined) {
        patch.depth = body.depth
        rootsChanged = true
      }
      if (Array.isArray(body.extensions)) {
        patch.extensions = body.extensions
        rootsChanged = true
      }
      if (typeof body.onlineQuality === 'string') patch.onlineQuality = body.onlineQuality
      if (Array.isArray(body.onlineSources)) patch.onlineSources = body.onlineSources
      if (typeof body.smartFallback === 'boolean') patch.smartFallback = body.smartFallback
      const config = await deps.settings.write(patch)
      if (rootsChanged) {
        deps.library.invalidateWalkCache()
        deps.sse.broadcast({ type: 'library.updated', reason: 'config' })
      }
      sendJson(res, 200, { ok: true, config, home: deps.settings.home, file: deps.settings.file })
      return true
    }

    if (pathname === '/browse' && method === 'GET') {
      const requested = (params.get('path') || params.get('dir') || deps.settings.home || '').trim()
      if (!requested) {
        const dirs: Array<{ name: string; path: string }> = []
        if (process.platform === 'win32') {
          for (let code = 65; code <= 90; code += 1) {
            const drive = `${String.fromCharCode(code)}:\\`
            try {
              await stat(drive)
              dirs.push({ name: drive.slice(0, 2), path: drive })
            } catch {
              // Drive missing.
            }
          }
        } else {
          dirs.push({ name: '/', path: '/' })
        }
        sendJson(res, 200, { ok: true, path: '', dir: '', parent: null, home: deps.settings.home, dirs, entries: dirs })
        return true
      }
      if (!isAbsolute(requested)) {
        fail(res, 400, 'BAD_PATH', '需要绝对路径')
        return true
      }
      let entries
      try {
        entries = await readdir(requested, { withFileTypes: true })
      } catch {
        fail(res, 404, 'NOT_FOUND', '目录不存在或不可读')
        return true
      }
      const dirs = entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => ({ name: e.name, path: join(requested, e.name) }))
        .sort((a, b) => a.name.localeCompare(b.name))
      const up = dirname(requested)
      const parent = up === requested ? '' : up
      sendJson(res, 200, { ok: true, path: requested, dir: requested, parent, home: deps.settings.home, dirs, entries: dirs })
      return true
    }

    if (pathname === '/library' && (method === 'GET' || method === 'HEAD')) {
      const config = await deps.settings.read()
      const result = await deps.library.scan({ refresh: params.get('refresh') === '1' })
      sendJson(res, 200, { ok: true, config, ...result })
      return true
    }

    if (pathname === '/stream' && (method === 'GET' || method === 'HEAD')) {
      const config = await deps.settings.read()
      const file = await resolveTrack(params.get('path') || params.get('key'), config.roots)
      if (!file) {
        fail(res, 404, 'NOT_FOUND', '文件不在已配置的音乐目录内')
        return true
      }
      await sendLocalStream(req, res, file)
      return true
    }

    if (pathname === '/cover' && method === 'GET') {
      const config = await deps.settings.read()
      const file = await resolveTrack(params.get('path') || params.get('key'), config.roots)
      if (!file) {
        fail(res, 404, 'NOT_FOUND', '文件不在已配置的音乐目录内')
        return true
      }
      await sendLocalCover(res, file)
      return true
    }

    if (pathname === '/lyrics/search' && method === 'GET') {
      const query = (params.get('q') || '').trim()
      if (!query) {
        fail(res, 400, 'NO_QUERY', '缺少搜索词')
        return true
      }
      try {
        const candidates = await searchLyricCandidates(query)
        sendJson(res, 200, { ok: true, candidates })
      } catch (err) {
        fail(res, 502, 'SEARCH_FAILED', err instanceof Error ? err.message : '歌词搜索失败')
      }
      return true
    }

    if (pathname === '/lyrics/fetch' && method === 'GET') {
      const id = (params.get('id') || '').trim()
      if (!id) {
        fail(res, 400, 'NO_ID', '缺少歌曲 id')
        return true
      }
      try {
        const lyric = (await fetchLyricById(id)) as { lrc: string; translation: string }
        sendJson(res, 200, { ok: true, lrc: lyric.lrc, translation: lyric.translation })
      } catch (err) {
        fail(res, 502, 'LYRIC_FAILED', err instanceof Error ? err.message : '歌词获取失败')
      }
      return true
    }

    if (pathname === '/lyrics/save' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const config = await deps.settings.read()
      const file = await resolveTrack(body.path, config.roots)
      if (!file) {
        fail(res, 404, 'NOT_FOUND', '文件不在已配置的音乐目录内')
        return true
      }
      const lrc = typeof body.lrc === 'string' ? body.lrc : ''
      if (!lrc.trim()) {
        fail(res, 400, 'EMPTY', '歌词为空')
        return true
      }
      let backup = ''
      try {
        const existing = (await readLyricsFor(file)) as { raw?: string }
        if (typeof existing.raw === 'string' && existing.raw.trim()) {
          backup = (await backupLyrics(file, existing.raw)) || ''
        }
      } catch {
        backup = ''
      }
      try {
        const target = await writeEmbeddedLyrics(file, lrc)
        await deps.library.refreshTrack(file)
        deps.sse.broadcast({ type: 'library.updated', reason: 'lyrics', affectedKey: makeLocalKey(file) })
        sendJson(res, 200, { ok: true, target, backup })
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'WRITE_FAILED'
        fail(res, 500, code, err instanceof Error ? err.message : String(err))
      }
      return true
    }

    if (pathname === '/lyrics' && method === 'GET') {
      const config = await deps.settings.read()
      const file = await resolveTrack(params.get('path') || params.get('key'), config.roots)
      if (!file) {
        fail(res, 404, 'NOT_FOUND', '文件不在已配置的音乐目录内')
        return true
      }
      const order = String(params.get('order') || '')
        .split(',')
        .map((p) => p.trim())
        .filter((p) => p === 'embedded' || p === 'lrc')
      const result = (await readLyricsFor(file, order.length > 0 ? order : undefined)) as {
        lines: Array<{ time: number; text: string; translation: string }>
        timed: boolean
        source: string | null
        file: string | null
      }
      const key = makeLocalKey(file)
      const offsetMs = deps.userState.getLyricOffset(key)
      const normalizedLines = result.lines.map((l) => ({
        t: l.time,
        time: l.time,
        text: l.text,
        ...(l.translation ? { translation: l.translation } : {}),
      }))
      sendJson(res, 200, {
        ok: true,
        trackKey: key,
        lines: normalizedLines,
        timed: result.timed,
        wordLevel: false,
        source: result.source,
        file: result.file,
        offsetMs,
      })
      return true
    }

    if (pathname === '/lyrics/calibrate' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const rawKey = String(body.key || body.path || '')
      const parsed = parseTrackKey(rawKey)
      if (!parsed) {
        fail(res, 400, 'BAD_REQUEST', '缺少曲目标识')
        return true
      }
      const offsetMs = Math.max(-60_000, Math.min(60_000, Math.round(Number(body.offsetMs) || 0)))

      // Online tracks also persist per-track lyric offset in SQLite!
      if (parsed.source !== 'local') {
        const saved = deps.userState.setLyricOffset(parsed.key, offsetMs)
        sendJson(res, 200, { ok: true, offsetMs: saved })
        return true
      }

      const config = await deps.settings.read()
      const file = await resolveTrack(parsed.absPath, config.roots)
      if (!file) {
        fail(res, 404, 'NOT_FOUND', '文件不在已配置的音乐目录内')
        return true
      }
      if (body.write === true) {
        const lyrics = (await readLyricsFor(file)) as {
          lines: Array<{ time: number; text: string; translation?: string }>
          raw?: string
        }
        if (lyrics.lines.length === 0) {
          fail(res, 404, 'NO_LYRICS', '没有可写回的歌词')
          return true
        }
        const raw = typeof lyrics.raw === 'string' && lyrics.raw.trim() ? lyrics.raw : serializeLrc(lyrics.lines)
        const shifted = shiftLrc(raw, offsetMs)
        const backup = await backupLyrics(file, raw)
        try {
          const target = await writeEmbeddedLyrics(file, shifted)
          const reset = deps.userState.setLyricOffset(makeLocalKey(file), 0)
          sendJson(res, 200, { ok: true, target, backup, offsetMs: reset })
        } catch (err) {
          const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'WRITE_FAILED'
          fail(res, 500, code, err instanceof Error ? err.message : String(err))
        }
        return true
      }
      const saved = deps.userState.setLyricOffset(makeLocalKey(file), offsetMs)
      sendJson(res, 200, { ok: true, offsetMs: saved })
      return true
    }

    if (pathname === '/tags' && method === 'GET') {
      const config = await deps.settings.read()
      const file = await resolveTrack(params.get('path'), config.roots)
      if (!file) {
        fail(res, 404, 'NOT_FOUND', '文件不在已配置的音乐目录内')
        return true
      }
      try {
        const result = (await readTags(file)) as { format: string; tags: Record<string, string> }
        sendJson(res, 200, { ok: true, format: result.format, tags: result.tags, canWrite: true })
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'TAGS_READ_FAILED'
        fail(res, code === 'UNSUPPORTED_FORMAT' ? 400 : 500, code, err instanceof Error ? err.message : String(err))
      }
      return true
    }

    if (pathname === '/tags' && method === 'PUT') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const config = await deps.settings.read()
      const file = await resolveTrack(body.path ?? params.get('path'), config.roots)
      if (!file) {
        fail(res, 404, 'NOT_FOUND', '文件不在已配置的音乐目录内')
        return true
      }
      try {
        const tagsPayload = body.tags && typeof body.tags === 'object' ? body.tags : body
        const result = (await writeTags(
          file,
          tagsPayload,
          typeof body.coverUrl === 'string' ? body.coverUrl : '',
        )) as { format: string; tags: Record<string, string> }
        clearCoverCache()
        const refreshed = await deps.library.refreshTrack(file)
        deps.sse.broadcast({ type: 'library.updated', reason: 'tags', affectedKey: makeLocalKey(file) })
        sendJson(res, 200, { ok: true, format: result.format, tags: result.tags, track: refreshed })
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'TAGS_WRITE_FAILED'
        const status = code === 'UNSUPPORTED_FORMAT' || code === 'INVALID_TAGS' || code === 'INVALID_COVER' ? 400 : 500
        fail(res, status, code, err instanceof Error ? err.message : String(err))
      }
      return true
    }

    if (pathname === '/online-search' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      try {
        const result = (await searchOnline({
          title: typeof body.title === 'string' ? body.title : '',
          artist: typeof body.artist === 'string' ? body.artist : '',
          album: typeof body.album === 'string' ? body.album : '',
        })) as { results: unknown[]; sources: unknown[] }
        sendJson(res, 200, { ok: true, results: result.results, candidates: result.results, sources: result.sources })
      } catch (err) {
        fail(res, 500, 'ONLINE_SEARCH_FAILED', err instanceof Error ? err.message : String(err))
      }
      return true
    }

    if (pathname === '/remove' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const config = await deps.settings.read()
      const list = Array.isArray(body.paths) ? body.paths : []
      if (list.length === 0) {
        fail(res, 400, 'NO_PATHS', '没有要删除的文件')
        return true
      }
      const validPaths: string[] = []
      const failed: Array<{ path: string; error: string }> = []
      for (const raw of list) {
        if (typeof raw !== 'string') continue
        const file = await resolveTrack(raw, config.roots)
        if (!file) failed.push({ path: raw, error: '不在音乐目录内' })
        else validPaths.push(file)
      }
      const resTrash = await deps.library.moveToTrash(validPaths)
      if (resTrash.moved.length > 0) {
        deps.sse.broadcast({ type: 'library.updated', reason: 'trash' })
      }
      sendJson(res, 200, {
        ok: true,
        moved: resTrash.moved,
        failed: [...failed, ...resTrash.failed],
        trash: resTrash.trashDir,
      })
      return true
    }

    if (pathname === '/trash' && method === 'GET') {
      sendJson(res, 200, { ok: true, items: await deps.library.listTrash() })
      return true
    }

    if (pathname === '/trash/restore' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const name = String(body.name || '')
      if (!name) {
        fail(res, 400, 'BAD_REQUEST', '缺少文件名')
        return true
      }
      const restored = await deps.library.restoreFromTrash(name)
      if (!restored.ok) {
        fail(res, 400, 'RESTORE_FAILED', restored.error || '恢复失败')
        return true
      }
      deps.sse.broadcast({ type: 'library.updated', reason: 'restore' })
      sendJson(res, 200, restored)
      return true
    }

    if (pathname === '/trash/empty' && method === 'POST') {
      let body: Record<string, unknown> = {}
      try {
        body = await readJson(req)
      } catch {
        body = {}
      }
      const name = typeof body.name === 'string' && body.name ? body.name : undefined
      const removed = await deps.library.emptyTrash(name)
      sendJson(res, 200, { ok: true, removed })
      return true
    }

    if (pathname === '/reveal' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const config = await deps.settings.read()
      const file = await resolveTrack(body.path, config.roots)
      if (!file) {
        fail(res, 404, 'NOT_FOUND', '文件不在已配置的音乐目录内')
        return true
      }
      try {
        const opener =
          process.platform === 'win32'
            ? { name: 'explorer.exe', args: [`/select,"${file}"`], verbatim: true }
            : process.platform === 'darwin'
              ? { name: 'open', args: ['-R', file], verbatim: false }
              : { name: 'xdg-open', args: [dirname(file)], verbatim: false }
        // Danger: spawns OS file manager with fixed executable and validated path (shell: false).
        const child = spawn(opener.name, opener.args, {
          detached: true,
          stdio: 'ignore',
          windowsVerbatimArguments: opener.verbatim,
        })
        child.on('error', () => {})
        child.unref()
        sendJson(res, 200, { ok: true })
      } catch (err) {
        fail(res, 500, 'REVEAL_FAILED', err instanceof Error ? err.message : String(err))
      }
      return true
    }

    return false
  }
}
