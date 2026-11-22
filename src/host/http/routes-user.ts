import type { IncomingMessage, ServerResponse } from 'node:http'
import { isOnlineProvider, legacyPathFromKey, makeLocalKey, makeOnlineKey, parseTrackKey } from '../../shared/track.ts'
import type { ControlAck, LikeLevel, PlayerRuntimeSnapshot, StatsRange, TrackSource } from '../../shared/types.ts'
import type { SettingsStore } from '../storage/settings.ts'
import type { UserStateService } from '../services/user-state.ts'
import type { PlaylistService, PlaylistTrackInput } from '../services/playlists.ts'
import type { ControlBridgeService } from '../services/control-bridge.ts'
import type { SseHub } from './sse.ts'
import { fail, readJson, resolveTrack, sendJson } from './helpers.ts'

export interface UserRouteDeps {
  settings: SettingsStore
  userState: UserStateService
  playlists: PlaylistService
  control: ControlBridgeService
  sse: SseHub
}

export function createUserRoutes(deps: UserRouteDeps) {
  return async function handleUser(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    method: string,
    params: URLSearchParams,
  ): Promise<boolean> {
    // ── SSE real-time channel ───────────────────────────────────────────
    if (pathname === '/events' && method === 'GET') {
      deps.sse.connect(req, res)
      return true
    }

    // ── Agent control bridge ────────────────────────────────────────────
    if (pathname === '/control/pending' && method === 'GET') {
      sendJson(res, 200, { ok: true, actions: deps.control.takeFallbackPending() })
      return true
    }

    if (pathname === '/control/ack' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const cmdId = String(body.cmdId || '')
      if (!cmdId) {
        fail(res, 400, 'BAD_REQUEST', '缺少 cmdId')
        return true
      }
      const ack: ControlAck = {
        cmdId,
        ok: body.ok === true,
        message: typeof body.message === 'string' ? body.message : undefined,
        state: body.state as PlayerRuntimeSnapshot | undefined,
      }
      deps.control.acknowledge(ack)
      sendJson(res, 200, { ok: true })
      return true
    }

    if (pathname === '/control/state' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      deps.control.updateState(body as unknown as PlayerRuntimeSnapshot)
      sendJson(res, 200, { ok: true })
      return true
    }

    // ── Unified 0..3 like levels (local + online) ───────────────────────
    if (pathname === '/likes' && method === 'GET') {
      const source = (params.get('source') || 'all').trim() as TrackSource | 'all'
      const level = Number(params.get('level') || 0) as LikeLevel
      const tracks = deps.userState.listLiked({ source, level })
      const map = deps.userState.getLikeLevelsMap()
      sendJson(res, 200, { ok: true, tracks, map, levels: map })
      return true
    }

    if (pathname === '/likes' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const key = String(body.key || body.path || '')
      const parsed = parseTrackKey(key)
      if (!parsed) {
        fail(res, 400, 'BAD_REQUEST', '缺少曲目标识')
        return true
      }
      const level = deps.userState.setLikeLevel(parsed.key, Number(body.level) || 0, body.meta)
      deps.sse.broadcast({ type: 'like.updated', trackKey: parsed.key, level })
      sendJson(res, 200, { ok: true, key: parsed.key, level })
      return true
    }

    // Legacy /favorites compatibility
    if (pathname === '/favorites' && method === 'GET') {
      const liked = deps.userState.listLiked({ source: 'local' })
      const favorites = liked.map((t) => ({ path: t.path, addedAt: t.addedAt || 0, level: t.likeLevel }))
      sendJson(res, 200, { ok: true, favorites })
      return true
    }

    if (pathname === '/favorites' && method === 'POST') {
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
      const resFav = deps.userState.toggleFavoriteLocal(makeLocalKey(file))
      deps.sse.broadcast({ type: 'like.updated', trackKey: makeLocalKey(file), level: resFav.level })
      const liked = deps.userState.listLiked({ source: 'local' })
      sendJson(res, 200, {
        ok: true,
        favorite: resFav.favorite,
        level: resFav.level,
        favorites: liked.map((t) => ({ path: t.path, addedAt: t.addedAt || 0, level: t.likeLevel })),
      })
      return true
    }

    // ── Unified recent play history ─────────────────────────────────────
    if (pathname === '/history' && method === 'GET') {
      const source = (params.get('source') || 'all').trim() as TrackSource | 'all'
      const limit = Number(params.get('limit') || 100)
      sendJson(res, 200, { ok: true, tracks: deps.userState.listHistory({ source, limit }) })
      return true
    }

    if (pathname === '/history' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const key = String(body.key || body.path || '')
      const parsed = parseTrackKey(key)
      if (!parsed) {
        fail(res, 400, 'BAD_REQUEST', '缺少曲目标识')
        return true
      }
      deps.userState.recordHistory(parsed.key, body.meta)
      sendJson(res, 200, { ok: true })
      return true
    }

    if (pathname === '/history' && method === 'DELETE') {
      const key = (params.get('key') || '').trim()
      const source = (params.get('source') || '').trim()
      if (key) {
        sendJson(res, 200, { ok: true, removed: deps.userState.removeHistory(key) })
      } else {
        const removed = deps.userState.clearHistory(
          source === 'local' || isOnlineProvider(source) ? (source as TrackSource) : undefined,
        )
        sendJson(res, 200, { ok: true, removed })
      }
      return true
    }

    // ── Hybrid playlists (local + online) ───────────────────────────────
    if (pathname === '/playlists' && method === 'GET') {
      sendJson(res, 200, { ok: true, playlists: deps.playlists.list() })
      return true
    }

    if (pathname === '/playlists' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const created = deps.playlists.create(typeof body.name === 'string' ? body.name : undefined, {
        description: typeof body.description === 'string' ? body.description : undefined,
        items: Array.isArray(body.items) ? (body.items as PlaylistTrackInput[]) : undefined,
      })
      if (!created) {
        fail(res, 400, 'LIMIT', '歌单数量已达上限')
        return true
      }
      sendJson(res, 200, { ok: true, playlist: created })
      return true
    }

    const playlistMatch = /^\/playlists\/([^/]+)$/.exec(pathname)
    if (playlistMatch) {
      const id = decodeURIComponent(playlistMatch[1]!)
      if (method === 'GET') {
        const pl = deps.playlists.get(id)
        if (!pl) {
          fail(res, 404, 'NOT_FOUND', '没有这个歌单')
          return true
        }
        sendJson(res, 200, { ok: true, playlist: pl })
        return true
      }
      if (method === 'PATCH') {
        let body: Record<string, unknown>
        try {
          body = await readJson(req)
        } catch {
          fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
          return true
        }
        const updated = deps.playlists.update(id, {
          name: typeof body.name === 'string' ? body.name : undefined,
          description: typeof body.description === 'string' ? body.description : undefined,
          add: Array.isArray(body.add) ? (body.add as Array<string | PlaylistTrackInput>) : undefined,
          remove: Array.isArray(body.remove) ? body.remove.map(String) : undefined,
          reorder: Array.isArray(body.reorder) ? body.reorder.map(String) : undefined,
        })
        if (!updated) {
          fail(res, 404, 'NOT_FOUND', '没有这个歌单')
          return true
        }
        sendJson(res, 200, { ok: true, playlist: updated })
        return true
      }
      if (method === 'DELETE') {
        const removed = deps.playlists.remove(id)
        if (!removed) {
          fail(res, 404, 'NOT_FOUND', '没有这个歌单')
          return true
        }
        sendJson(res, 200, { ok: true })
        return true
      }
    }

    // ── Unified listening statistics & play counts ──────────────────────
    if (pathname === '/stats' && method === 'GET') {
      const rawRange = (params.get('range') || 'week').trim()
      const range: StatsRange =
        rawRange === 'week' || rawRange === 'month' || rawRange === 'year' || rawRange === 'all' ? rawRange : 'all'
      const summary = deps.userState.summarizeStats(range)
      // Backward-compatible `tracks` and `online` maps alongside v2 `rows`/`totals`/`daily`/`topArtists`.
      const tracks: Record<string, { plays: number; playSeconds: number; lastPlayedAt: number }> = {}
      const online: Record<
        string,
        {
          provider: string
          id: string
          plays: number
          playSeconds: number
          lastPlayedAt: number
          title: string
          artist: string
          album: string
          coverUrl: string
        }
      > = {}
      for (const r of summary.rows) {
        if (r.source === 'local') {
          tracks[r.absPath || legacyPathFromKey(r.key)] = {
            plays: r.plays,
            playSeconds: r.playSeconds,
            lastPlayedAt: r.lastPlayedAt,
          }
        } else {
          online[`${r.source}:${r.providerId || ''}`] = {
            provider: r.source,
            id: r.providerId || '',
            plays: r.plays,
            playSeconds: r.playSeconds,
            lastPlayedAt: r.lastPlayedAt,
            title: r.title,
            artist: r.artist,
            album: r.album,
            coverUrl: r.coverUrl || '',
          }
        }
      }
      sendJson(res, 200, { ...summary, tracks, online })
      return true
    }

    if (pathname === '/listen' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const key = String(body.key || body.path || '')
      const parsed = parseTrackKey(key)
      if (!parsed) {
        fail(res, 400, 'BAD_REQUEST', '缺少曲目标识')
        return true
      }
      const updated = deps.userState.recordListening(parsed.key, {
        deltaPlays: body.deltaPlays !== undefined ? Number(body.deltaPlays) : undefined,
        seconds: body.seconds !== undefined ? Number(body.seconds) : undefined,
        positionSec: body.positionSec !== undefined ? Number(body.positionSec) : undefined,
        meta: body.meta,
      })
      deps.sse.broadcast({
        type: 'stats.updated',
        trackKey: parsed.key,
        plays: updated.plays,
        playSeconds: updated.playSeconds,
      })
      sendJson(res, 200, { ok: true, key: parsed.key, ...updated })
      return true
    }

    if (pathname === '/play-counts' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const all = deps.userState.legacyPlayCountsAll()
      if (provider) {
        if (!isOnlineProvider(provider)) {
          fail(res, 400, 'BAD_PROVIDER', '未知平台')
          return true
        }
        sendJson(res, 200, { ok: true, provider, counts: { [provider]: all[provider] || {} } })
        return true
      }
      sendJson(res, 200, { ok: true, counts: all })
      return true
    }

    if (pathname === '/play-counts' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const provider = String(body.provider || '')
      const id = String(body.id || '')
      if (!isOnlineProvider(provider) || !id) {
        fail(res, 400, 'BAD_REQUEST', '缺少 provider / id')
        return true
      }
      const key = makeOnlineKey(provider, id)
      const reportsSeconds = body.seconds !== undefined
      const delta = body.delta === undefined ? (reportsSeconds ? 0 : 1) : Number(body.delta)
      const updated = deps.userState.recordListening(key, {
        ...(body.plays !== undefined ? { absolutePlays: Number(body.plays) } : { deltaPlays: delta }),
        seconds: body.seconds !== undefined ? Number(body.seconds) : undefined,
        meta: body.meta,
      })
      deps.sse.broadcast({
        type: 'stats.updated',
        trackKey: key,
        plays: updated.plays,
        playSeconds: updated.playSeconds,
      })
      sendJson(res, 200, {
        ok: true,
        provider,
        id,
        plays: updated.plays,
        seconds: updated.playSeconds,
        lastAt: updated.lastPlayedAt,
      })
      return true
    }

    if (pathname === '/play' && method === 'POST') {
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
      const updated = deps.userState.recordListening(makeLocalKey(file), { deltaPlays: 1 })
      sendJson(res, 200, { ok: true, plays: updated.plays })
      return true
    }

    if (pathname === '/playback' && method === 'POST') {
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
      const seconds = Number(body.seconds)
      if (!Number.isFinite(seconds) || seconds <= 0) {
        fail(res, 400, 'BAD_SECONDS', 'seconds 必须是正数')
        return true
      }
      const updated = deps.userState.recordListening(makeLocalKey(file), {
        seconds,
        positionSec: body.positionSec !== undefined ? Number(body.positionSec) : undefined,
      })
      sendJson(res, 200, { ok: true, path: file, playSeconds: updated.playSeconds, plays: updated.plays })
      return true
    }

    if (pathname === '/position' && method === 'GET') {
      const raw = (params.get('key') || params.get('path') || '').trim()
      const parsed = parseTrackKey(raw)
      if (!parsed) {
        fail(res, 400, 'BAD_REQUEST', '缺少曲目标识')
        return true
      }
      sendJson(res, 200, { ok: true, key: parsed.key, lastPositionSec: deps.userState.getPosition(parsed.key) })
      return true
    }

    if (pathname === '/position' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const parsed = parseTrackKey(String(body.key || body.path || ''))
      const sec = Number(body.seconds)
      if (!parsed || !Number.isFinite(sec) || sec < 0) {
        fail(res, 400, 'BAD_POSITION', '参数不正确')
        return true
      }
      const saved = deps.userState.setPosition(parsed.key, sec)
      sendJson(res, 200, { ok: true, key: parsed.key, lastPositionSec: saved })
      return true
    }

    if (pathname === '/state' && method === 'GET') {
      sendJson(res, 200, { ok: true, state: deps.userState.readPlayback() })
      return true
    }

    if (pathname === '/state' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const state = deps.userState.writePlayback(body)
      if (!state) {
        fail(res, 400, 'BAD_STATE', '播放状态格式不正确')
        return true
      }
      sendJson(res, 200, { ok: true, state })
      return true
    }

    return false
  }
}
