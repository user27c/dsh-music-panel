import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { isOnlineProvider, makeOnlineKey } from '../../shared/track.ts'
import type { OnlinePlaylistSummary, OnlineProvider, UnifiedTrack } from '../../shared/types.ts'
import type { SettingsStore } from '../storage/settings.ts'
import type { ProviderStore } from '../storage/provider-store.ts'
import type { OnlineCacheService } from '../services/online-cache.ts'
import type { UserStateService } from '../services/user-state.ts'
import type { LibraryService } from '../services/library.ts'
import * as providers from '../providers/registry.ts'
import {
  ONLINE_UA,
  coverRefererFor,
  fail,
  isAllowedCoverHost,
  onlineReferer,
  parseRange,
  pipeFile,
  readJson,
  sendJson,
} from './helpers.ts'

import type { MusicDatabase } from '../storage/db.ts'
import type { SseHub } from './sse.ts'

export interface OnlineRouteDeps {
  settings: SettingsStore
  providerStore: ProviderStore
  onlineCache: OnlineCacheService
  userState: UserStateService
  library: LibraryService
  musicDb?: MusicDatabase
  sse?: SseHub
}

export function createOnlineRoutes(deps: OnlineRouteDeps) {
  let kugouProfileTried = false
  const primeInflight = new Set<string>()
  const PRIME_MAX = 2
  const PRIME_BYTE_CAP = 120 * 1024 * 1024
  const PRIME_TIMEOUT_MS = 25_000

  const inflightSwr = new Map<string, Promise<unknown>>()
  const memSwr = new Map<string, { data: unknown; savedAt: number }>()

  function readSwr<T>(key: string): { data: T; savedAt: number } | null {
    const mem = memSwr.get(key)
    if (mem) return mem as { data: T; savedAt: number }
    const fromDb = deps.musicDb?.getKv<{ data: T; savedAt: number }>(key) ?? null
    if (fromDb && typeof fromDb.savedAt === 'number') {
      memSwr.set(key, fromDb)
      return fromDb
    }
    return null
  }

  function writeSwr<T>(key: string, data: T): { data: T; savedAt: number } {
    const entry = { data, savedAt: Date.now() }
    memSwr.set(key, entry)
    try {
      deps.musicDb?.setKv(key, entry)
    } catch {
      // non-fatal
    }
    return entry
  }

  function clearSwrPrefix(prefix: string): void {
    for (const k of memSwr.keys()) {
      if (k.startsWith(prefix)) memSwr.delete(k)
    }
    try {
      deps.musicDb?.db.prepare('DELETE FROM kv_state WHERE key LIKE ?').run(`${prefix}%`)
    } catch {
      // non-fatal
    }
  }

  async function resolveSwr<T>(
    key: string,
    ttlMs: number,
    forceRefresh: boolean,
    fetcher: () => Promise<T>,
    options?: {
      acceptCached?: (data: T) => boolean
      shouldCache?: (fresh: T, existing: T | null) => boolean
      failOnForceError?: boolean
    },
  ): Promise<{ data: T; cached: boolean; stale: boolean; cachedAt: number }> {
    const rawExisting = readSwr<T>(key)
    let existing: { data: T; savedAt: number } | null = rawExisting
    if (rawExisting && options?.acceptCached && !options.acceptCached(rawExisting.data)) {
      existing = null
      memSwr.delete(key)
      try {
        deps.musicDb?.db.prepare('DELETE FROM kv_state WHERE key = ?').run(key)
      } catch {
        // non-fatal
      }
    }
    const runFetch = (): Promise<T> => {
      const running = inflightSwr.get(key)
      if (running) return running as Promise<T>
      const p = fetcher()
        .then((fresh) => {
          if (!options?.shouldCache || options.shouldCache(fresh, existing?.data ?? null)) {
            writeSwr(key, fresh)
          }
          return fresh
        })
        .finally(() => {
          inflightSwr.delete(key)
        })
      inflightSwr.set(key, p)
      return p
    }

    if (!forceRefresh && existing) {
      const stale = Date.now() - existing.savedAt > ttlMs
      if (stale) {
        void runFetch()
          .then(() => {
            deps.sse?.broadcast({ type: 'library.updated', reason: `swr:${key}` })
          })
          .catch(() => {})
      }
      return { data: existing.data, cached: true, stale, cachedAt: existing.savedAt }
    }

    try {
      const fresh = await runFetch()
      return { data: fresh, cached: false, stale: false, cachedAt: Date.now() }
    } catch (err) {
      if (forceRefresh && (options?.failOnForceError || providers.isAuthExpiredError(err))) {
        throw err
      }
      if (existing) {
        return { data: existing.data, cached: true, stale: true, cachedAt: existing.savedAt }
      }
      throw err
    }
  }

  function mergeUserState(tracks: UnifiedTrack[], cachedMap?: Record<string, boolean>): UnifiedTrack[] {
    const states = deps.userState.getAllStatesMap()
    return tracks.map((t) => {
      const st = states.get(t.key)
      return {
        ...t,
        likeLevel: st?.likeLevel ?? 0,
        plays: st?.plays ?? 0,
        playSeconds: st?.playSeconds ?? 0,
        lastPlayedAt: st?.lastPlayedAt ?? 0,
        ...(cachedMap && t.providerId ? { cached: cachedMap[t.providerId] === true } : {}),
      }
    })
  }

  async function enrichOnlineTracks(provider: OnlineProvider, tracks: UnifiedTrack[]): Promise<UnifiedTrack[]> {
    const ids = tracks.map((t) => t.providerId || '').filter(Boolean).slice(0, 500)
    const cfg = await deps.settings.read()
    const { cached } = ids.length > 0 ? await deps.onlineCache.batchStatus(provider, ids, cfg.onlineQuality) : { cached: {} }
    return mergeUserState(tracks, cached)
  }

  async function resolveWithFallback(
    provider: OnlineProvider,
    id: string,
    titleHint: string,
    artistHint: string,
  ): Promise<{ provider: OnlineProvider; id: string; url: string; quality: string; fallbackFrom?: OnlineProvider }> {
    const config = await deps.settings.read()
    const quality = config.onlineQuality || 'standard'
    const cookie = await deps.providerStore.cookie(provider)
    let session = await deps.providerStore.session(provider)
    if (provider === 'kugou' && !session.mid) {
      session = providers.createKugouDevice()
      await deps.providerStore.setSession('kugou', session)
    }

    let stream: { url: string; quality: string; dfid?: string } = { url: '', quality: '' }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        stream = await providers.resolveStream(provider, id, cookie, session, quality)
        break
      } catch (err) {
        if (attempt === 1) throw err
        await new Promise((r) => setTimeout(r, 400))
      }
    }
    if (provider === 'kugou' && stream.dfid && (!session.dfid || session.dfid === '-')) {
      await deps.providerStore.setSession('kugou', { dfid: stream.dfid })
    }
    if (stream.url) return { provider, id, url: stream.url, quality: stream.quality }

    // Smart source fallback (opt-in): try other enabled providers if title is known.
    if (config.smartFallback && titleHint) {
      const q = `${titleHint} ${artistHint}`.trim()
      for (const alt of config.onlineSources) {
        if (alt === provider) continue
        try {
          const altCookie = await deps.providerStore.cookie(alt)
          const altSession = await deps.providerStore.session(alt)
          const hits = await providers.search(alt, q, altCookie)
          const first = hits[0]
          if (!first?.providerId) continue
          const altStream = await providers.resolveStream(alt, first.providerId, altCookie, altSession, quality)
          if (altStream.url) {
            return {
              provider: alt,
              id: first.providerId,
              url: altStream.url,
              quality: altStream.quality,
              fallbackFrom: provider,
            }
          }
        } catch {
          // Try next alternative provider.
        }
      }
    }
    return { provider, id, url: '', quality: '' }
  }

  async function primeStream(provider: OnlineProvider, id: string): Promise<number> {
    const config = await deps.settings.read()
    const quality = config.onlineQuality || 'standard'
    if ((await deps.onlineCache.lookup(provider, id, quality)) !== null) return -1
    const resolved = await resolveWithFallback(provider, id, '', '')
    if (!resolved.url) return 0
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PRIME_TIMEOUT_MS)
    try {
      const upstream = await fetch(resolved.url, {
        signal: controller.signal,
        headers: { 'User-Agent': ONLINE_UA, Referer: onlineReferer(resolved.provider) },
      })
      if (!upstream.ok || !upstream.body) return 0
      const contentType = upstream.headers.get('content-type') || 'audio/mpeg'
      const declared = Number(upstream.headers.get('content-length') || 0)
      if (declared > PRIME_BYTE_CAP) return 0
      const sink = await deps.onlineCache.createSink(provider, id, contentType, declared, {
        requestedQuality: quality,
        actualQuality: resolved.quality || '',
      })
      if (!sink) return 0
      let written = 0
      try {
        const reader = upstream.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value) continue
          written += value.length
          if (written > PRIME_BYTE_CAP) {
            await reader.cancel().catch(() => {})
            await sink.abort()
            return 0
          }
          sink.write(value)
        }
      } catch {
        await sink.abort()
        return 0
      }
      await sink.finish()
      return written
    } finally {
      clearTimeout(timer)
    }
  }

  return async function handleOnline(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    method: string,
    params: URLSearchParams,
  ): Promise<boolean> {
    if (!pathname.startsWith('/online')) return false

    if (pathname === '/online/providers' && method === 'GET') {
      let summary = await deps.providerStore.summary()
      if (summary.kugou.loggedIn && !summary.kugou.nickname && !kugouProfileTried) {
        kugouProfileTried = true
        try {
          const session = await deps.providerStore.session('kugou')
          const profile = await providers.kugouProfile(session)
          if (profile.nickname || profile.vipLevel > 0) {
            await deps.providerStore.setLogin('kugou', {
              nickname: profile.nickname,
              vip_level: profile.vipLevel > 0 ? String(profile.vipLevel) : '',
            })
            summary = await deps.providerStore.summary()
          }
        } catch {
          // Keep existing summary.
        }
      }
      const enriched = {
        kugou: { ...summary.kugou, capabilities: providers.PROVIDER_CAPABILITIES.kugou },
        netease: { ...summary.netease, capabilities: providers.PROVIDER_CAPABILITIES.netease },
        qq: { ...summary.qq, capabilities: providers.PROVIDER_CAPABILITIES.qq },
      }
      const [cfg, cacheStats] = await Promise.all([deps.settings.read(), deps.onlineCache.stats()])
      sendJson(res, 200, {
        ok: true,
        providers: enriched,
        enabled: cfg.onlineSources,
        quality: cfg.onlineQuality,
        smartFallback: cfg.smartFallback,
        cache: cacheStats,
      })
      return true
    }

    if (pathname === '/online/search' && method === 'GET') {
      const providerParam = (params.get('provider') || params.get('source') || 'all').trim()
      const query = (params.get('q') || '').trim()
      const limit = Math.max(1, Math.min(80, Number(params.get('limit') || 30) || 30))
      if (!query) {
        fail(res, 400, 'NO_QUERY', '缺少搜索词')
        return true
      }

      if (providerParam === 'all') {
        const cfg = await deps.settings.read()
        const targets = cfg.onlineSources.filter(isOnlineProvider)
        const settled = await Promise.all(
          targets.map(async (p) => {
            try {
              const cookie = await deps.providerStore.cookie(p)
              const raw = await providers.search(p, query, cookie)
              const enriched = await enrichOnlineTracks(p, raw.slice(0, limit))
              return { provider: p, tracks: enriched, error: '' }
            } catch (err) {
              return { provider: p, tracks: [] as UnifiedTrack[], error: err instanceof Error ? err.message : String(err) }
            }
          }),
        )
        const tracks: UnifiedTrack[] = []
        const errors: Record<string, string> = {}
        for (const item of settled) {
          tracks.push(...item.tracks)
          if (item.error) errors[item.provider] = item.error
        }
        sendJson(res, 200, { ok: true, provider: 'all', query, tracks, results: tracks, errors })
        return true
      }

      if (!isOnlineProvider(providerParam)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      try {
        const cookie = await deps.providerStore.cookie(providerParam)
        const raw = await providers.search(providerParam, query, cookie)
        const results = await enrichOnlineTracks(providerParam, raw.slice(0, limit))
        sendJson(res, 200, { ok: true, provider: providerParam, query, tracks: results, results, errors: {} })
      } catch (err) {
        fail(res, 502, 'SEARCH_FAILED', err instanceof Error ? err.message : '在线搜索失败', { retryable: true })
      }
      return true
    }

    if (pathname === '/online/stream' && (method === 'GET' || method === 'HEAD')) {
      const provider = (params.get('provider') || '').trim()
      const id = (params.get('id') || '').trim()
      const titleHint = (params.get('title') || '').trim()
      const artistHint = (params.get('artist') || '').trim()
      if (!isOnlineProvider(provider) || !id) {
        fail(res, 400, 'BAD_REQUEST', '缺少 provider / id')
        return true
      }
      try {
        const config = await deps.settings.read()
        const quality = config.onlineQuality || 'standard'
        // 1) Serve from disk cache when available at requested quality.
        const cached = await deps.onlineCache.lookup(provider, id, quality)
        if (cached) {
          const baseHeaders = {
            'content-type': cached.contentType,
            'accept-ranges': 'bytes',
            'cache-control': 'public, max-age=604800',
            'x-music-cache': 'hit',
          }
          if (method === 'HEAD') {
            res.writeHead(200, { ...baseHeaders, 'content-length': cached.size })
            res.end()
            return true
          }
          const range = parseRange(req.headers.range, cached.size)
          if (range?.invalid) {
            res.writeHead(416, { ...baseHeaders, 'content-range': `bytes */${cached.size}` })
            res.end()
            return true
          }
          if (range && !(range.start === 0 && range.end === cached.size - 1)) {
            res.writeHead(206, {
              ...baseHeaders,
              'content-length': range.end - range.start + 1,
              'content-range': `bytes ${range.start}-${range.end}/${cached.size}`,
            })
            pipeFile(createReadStream(cached.file, { start: range.start, end: range.end }), req, res)
            return true
          }
          res.writeHead(200, { ...baseHeaders, 'content-length': cached.size })
          pipeFile(createReadStream(cached.file), req, res)
          return true
        }

        // 2) Cache miss: resolve stream URL & proxy with Range 206 + streaming cache sink.
        const resolved = await resolveWithFallback(provider, id, titleHint, artistHint)
        if (!resolved.url) {
          fail(res, 404, 'NO_STREAM', '该曲目暂不可播（可能需要登录或会员权限）', { action: 'relogin' })
          return true
        }

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15_000)
        const onReqClose = () => controller.abort()
        req.on('close', onReqClose)

        const rangeHeader = req.headers.range
        const hasRange = typeof rangeHeader === 'string' && rangeHeader !== ''
        let rangeStart = 0
        let rangeEnd = -1
        if (hasRange) {
          const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
          if (m) {
            if (m[1] !== '') rangeStart = Number.parseInt(m[1]!, 10)
            if (m[2] !== '') rangeEnd = Number.parseInt(m[2]!, 10)
          } else {
            rangeStart = -1
          }
        }
        const fullFromStart = hasRange && rangeStart === 0 && rangeEnd === -1

        const upstreamHeaders: Record<string, string> = {
          'User-Agent': ONLINE_UA,
          Referer: onlineReferer(resolved.provider),
        }
        if (hasRange) upstreamHeaders.Range = rangeHeader

        let upstream: Response
        try {
          upstream = await fetch(resolved.url, {
            redirect: 'follow',
            signal: controller.signal,
            headers: upstreamHeaders,
          })
        } finally {
          clearTimeout(timer)
        }

        if (upstream.status === 416) {
          req.off('close', onReqClose)
          res.writeHead(416, { 'content-range': upstream.headers.get('content-range') || '' })
          res.end()
          return true
        }
        if (!upstream.ok) {
          req.off('close', onReqClose)
          fail(res, 502, 'UPSTREAM_FAILED', `HTTP ${upstream.status}`, { retryable: true })
          return true
        }

        const headers: Record<string, string> = {
          'content-type': upstream.headers.get('content-type') || 'audio/mpeg',
          'cache-control': 'no-store',
          'accept-ranges': 'bytes',
          'x-music-cache': 'miss',
        }
        const length = upstream.headers.get('content-length')
        if (length !== null) headers['content-length'] = length
        const contentRange = upstream.headers.get('content-range')
        if (contentRange !== null) headers['content-range'] = contentRange

        res.writeHead(upstream.status === 206 ? 206 : 200, headers)
        if (method === 'HEAD') {
          req.off('close', onReqClose)
          if (upstream.body) upstream.body.cancel().catch(() => {})
          res.end()
          return true
        }

        const declared = Number(headers['content-length'] || 0)
        const fullRangeMatch = /^bytes 0-(\d+)\/(\d+)$/.exec(String(headers['content-range'] || ''))
        const fullRangeBody =
          fullRangeMatch !== null && Number(fullRangeMatch[1]) === Number(fullRangeMatch[2]) - 1
        const trackKey = `${provider}:${id}`
        const cacheable =
          (!hasRange || (fullFromStart && fullRangeBody)) &&
          (upstream.status === 200 || upstream.status === 206) &&
          !primeInflight.has(trackKey) &&
          (declared === 0 || declared <= PRIME_BYTE_CAP)

        let sink = null
        if (cacheable) {
          sink = await deps.onlineCache.createSink(provider, id, headers['content-type']!, declared, {
            requestedQuality: quality,
            actualQuality: resolved.quality || '',
          })
          if (sink) primeInflight.add(trackKey)
        }

        let written = 0
        let interrupted = false
        let truncated = false
        try {
          if (upstream.body) {
            const reader = upstream.body.getReader()
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              if (!value) continue
              if (res.writableEnded || res.destroyed) {
                interrupted = true
                controller.abort()
                await reader.cancel().catch(() => {})
                break
              }
              res.write(value)
              written += value.length
              if (sink) {
                if (written <= PRIME_BYTE_CAP) {
                  sink.write(value)
                } else {
                  truncated = true
                  await sink.abort()
                  sink = null
                }
              }
            }
          }
        } catch {
          interrupted = true
        } finally {
          req.off('close', onReqClose)
        }
        if (!res.writableEnded && !res.destroyed) res.end()
        if (sink) {
          const complete = !interrupted && !truncated && (declared > 0 ? written === declared : written > 0)
          const cleanup = complete ? sink.finish() : sink.abort()
          void cleanup.finally(() => primeInflight.delete(trackKey))
        } else if (cacheable) {
          primeInflight.delete(trackKey)
        }
      } catch (err) {
        if (res.headersSent) {
          if (!res.writableEnded) res.end()
          return true
        }
        const msg = err instanceof Error ? err.message : '在线播放失败'
        if (providers.isAuthExpiredError(err)) {
          fail(res, 401, 'AUTH_EXPIRED', msg, { action: 'relogin' })
        } else {
          fail(res, 502, 'STREAM_FAILED', msg, { retryable: true })
        }
      }
      return true
    }

    if (pathname === '/online/lyric' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const id = (params.get('id') || '').trim()
      if (!isOnlineProvider(provider) || !id) {
        fail(res, 400, 'BAD_REQUEST', '缺少 provider / id')
        return true
      }
      const key = makeOnlineKey(provider, id)
      const offsetMs = deps.userState.getLyricOffset(key)
      try {
        const cached = await deps.onlineCache.readMeta<{
          lrc?: string
          translation?: string
          lines?: unknown[]
          wordLevel?: boolean
          source?: string
        }>(provider, id, 'lyric')
        if (cached && Array.isArray(cached.lines) && cached.lines.length > 0) {
          sendJson(res, 200, {
            ok: true,
            trackKey: key,
            lrc: cached.lrc || '',
            translation: cached.translation || '',
            lines: cached.lines,
            timed: true,
            wordLevel: cached.wordLevel === true,
            source: cached.source || 'lrc',
            offsetMs,
            cached: true,
          })
          return true
        }
        const cookie = await deps.providerStore.cookie(provider)
        const result = await providers.lyric(provider, id, cookie)
        if (result.lines.length > 0 || result.lrc !== '') {
          void deps.onlineCache.writeMeta(provider, id, 'lyric', {
            lrc: result.lrc,
            translation: result.translation,
            lines: result.lines,
            wordLevel: result.wordLevel,
            source: result.source,
            at: Date.now(),
          })
        }
        sendJson(res, 200, {
          ok: true,
          trackKey: key,
          lrc: result.lrc,
          translation: result.translation,
          lines: result.lines,
          timed: result.lines.length > 0,
          wordLevel: result.wordLevel,
          source: result.source,
          offsetMs,
        })
      } catch (err) {
        fail(res, 502, 'LYRIC_FAILED', err instanceof Error ? err.message : '在线歌词获取失败')
      }
      return true
    }

    if (pathname === '/online/discover' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const kind = (params.get('kind') || '').trim()
      const force = params.get('refresh') === '1'
      if (!isOnlineProvider(provider)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      if (kind !== 'daily' && kind !== 'history') {
        fail(res, 400, 'BAD_KIND', '未知的发现类型')
        return true
      }
      try {
        const swr = await resolveSwr(`swr:discover:${provider}:${kind}`, 30 * 60_000, force, async () => {
          const session = await deps.providerStore.session(provider)
          return providers.discover(provider, kind, session)
        })
        const songs = await enrichOnlineTracks(provider, swr.data.songs)
        sendJson(res, 200, {
          ok: true,
          provider,
          kind,
          name: swr.data.name,
          trackCount: songs.length,
          songs,
          tracks: songs,
          cached: swr.cached,
          cachedAt: swr.cachedAt,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : '获取失败'
        if (providers.isAuthExpiredError(err)) {
          fail(res, 401, 'AUTH_EXPIRED', msg, { action: 'relogin' })
        } else {
          fail(res, 502, 'DISCOVER_FAILED', msg, { retryable: true })
        }
      }
      return true
    }

    if (pathname === '/online/toplists' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const force = params.get('refresh') === '1'
      if (!isOnlineProvider(provider)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      try {
        const swr = await resolveSwr(`swr:toplists:${provider}`, 4 * 60 * 60_000, force, async () => {
          const cookie = await deps.providerStore.cookie(provider)
          const session = await deps.providerStore.session(provider)
          return providers.topLists(provider, cookie, session)
        })
        sendJson(res, 200, { ok: true, provider, lists: swr.data, cached: swr.cached, cachedAt: swr.cachedAt })
      } catch (err) {
        fail(res, 502, 'TOPLISTS_FAILED', err instanceof Error ? err.message : '榜单列表获取失败')
      }
      return true
    }

    if (pathname === '/online/toplist-songs' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const id = (params.get('id') || '').trim()
      const force = params.get('refresh') === '1'
      if (!isOnlineProvider(provider) || !id) {
        fail(res, 400, 'BAD_REQUEST', '缺少 provider / id')
        return true
      }
      try {
        const swr = await resolveSwr(`swr:toplist-songs:${provider}:${id}`, 60 * 60_000, force, async () => {
          const cookie = await deps.providerStore.cookie(provider)
          const session = await deps.providerStore.session(provider)
          return providers.topListSongs(provider, id, cookie, session)
        })
        const songs = await enrichOnlineTracks(provider, swr.data.songs)
        sendJson(res, 200, {
          ok: true,
          provider,
          id,
          name: swr.data.name,
          cover: swr.data.cover,
          songs,
          tracks: songs,
          cached: swr.cached,
          cachedAt: swr.cachedAt,
        })
      } catch (err) {
        fail(res, 502, 'TOPLIST_SONGS_FAILED', err instanceof Error ? err.message : '榜单曲目获取失败')
      }
      return true
    }

    if (pathname === '/online/recommended-playlists' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const force = params.get('refresh') === '1'
      if (!isOnlineProvider(provider)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      try {
        const swr = await resolveSwr(`swr:rec-playlists:${provider}`, 2 * 60 * 60_000, force, async () => {
          const cookie = await deps.providerStore.cookie(provider)
          const session = await deps.providerStore.session(provider)
          return providers.recommendedPlaylists(provider, cookie, session)
        })
        sendJson(res, 200, { ok: true, provider, playlists: swr.data, cached: swr.cached, cachedAt: swr.cachedAt })
      } catch (err) {
        fail(res, 502, 'RECOMMENDED_FAILED', err instanceof Error ? err.message : '推荐歌单获取失败')
      }
      return true
    }

    if (pathname === '/online/my-playlists' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const force = params.get('refresh') === '1'
      if (!isOnlineProvider(provider)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      try {
        const swr = await resolveSwr(
          `swr:my-playlists:${provider}`,
          30 * 60_000,
          force,
          async () => {
            const cookie = await deps.providerStore.cookie(provider)
            const session = await deps.providerStore.session(provider)
            return providers.myPlaylists(provider, cookie, session)
          },
          {
            failOnForceError: true,
            shouldCache: (fresh, prev) => fresh.length > 0 || !prev || prev.length === 0,
          },
        )
        sendJson(res, 200, { ok: true, provider, playlists: swr.data, cached: swr.cached, cachedAt: swr.cachedAt })
      } catch (err) {
        const msg = err instanceof Error ? err.message : '歌单获取失败'
        if (providers.isAuthExpiredError(err)) {
          fail(res, 401, 'AUTH_EXPIRED', msg, { action: 'relogin' })
        } else {
          fail(res, 502, 'PLAYLISTS_FAILED', msg, { retryable: true })
        }
      }
      return true
    }

    if (pathname === '/online/playlist-songs' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const id = (params.get('id') || '').trim()
      const kind = (params.get('kind') || '').trim()
      const force = params.get('refresh') === '1'
      if (!isOnlineProvider(provider) || !id) {
        fail(res, 400, 'BAD_REQUEST', '缺少 provider / id')
        return true
      }
      try {
        const cachedMyPlaylists = readSwr<OnlinePlaylistSummary[]>(`swr:my-playlists:${provider}`)?.data
        const knownPlaylist = cachedMyPlaylists?.find((item) => String(item.id) === id)
        const knownTrackCount = knownPlaylist ? Number(knownPlaylist.trackCount) || 0 : -1
        const effectiveKind = kind || knownPlaylist?.kind || ''
        const swr = await resolveSwr(
          `swr:playlist-songs:${provider}:${id}`,
          60 * 60_000,
          force,
          async () => {
            const cookie = await deps.providerStore.cookie(provider)
            const session = await deps.providerStore.session(provider)
            return providers.playlistSongs(provider, id, cookie, session, {
              ...(effectiveKind ? { kind: effectiveKind } : {}),
              ...(cachedMyPlaylists ? { cachedPlaylists: cachedMyPlaylists } : {}),
            })
          },
          {
            failOnForceError: true,
            acceptCached: (data) => data.songs.length > 0 || (knownTrackCount === 0 && effectiveKind === 'own'),
            shouldCache: (fresh, prev) =>
              fresh.songs.length > 0 || (knownTrackCount === 0 && (!prev || prev.songs.length === 0)),
          },
        )
        const songs = await enrichOnlineTracks(provider, swr.data.songs)
        sendJson(res, 200, {
          ok: true,
          provider,
          name: swr.data.name,
          cover: swr.data.cover,
          trackCount: swr.data.trackCount,
          songs,
          tracks: songs,
          cached: swr.cached,
          cachedAt: swr.cachedAt,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : '歌单歌曲获取失败'
        if (providers.isAuthExpiredError(err)) {
          fail(res, 401, 'AUTH_EXPIRED', msg, { action: 'relogin' })
        } else {
          fail(res, 502, 'PLAYLIST_SONGS_FAILED', msg, { retryable: true })
        }
      }
      return true
    }

    if (pathname === '/online/playlist-add' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const provider = String(body.provider || '')
      const playlistId = String(body.playlistId || '')
      const trackId = String(body.trackId || '')
      const trackName = String(body.trackName || '')
      if (!isOnlineProvider(provider) || !playlistId || !trackId) {
        fail(res, 400, 'BAD_REQUEST', '缺少 provider / playlistId / trackId')
        return true
      }
      try {
        const cookie = await deps.providerStore.cookie(provider)
        const session = await deps.providerStore.session(provider)
        const added = await providers.addTrackToCloudPlaylist(provider, playlistId, trackId, trackName, cookie, session)
        sendJson(res, 200, { ok: added })
      } catch (err) {
        fail(res, 502, 'CLOUD_PLAYLIST_ADD_FAILED', err instanceof Error ? err.message : '添加到云端歌单失败')
      }
      return true
    }

    if (pathname === '/online/prime' && method === 'POST') {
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
      const key = `${provider}:${id}`
      if (primeInflight.has(key) || primeInflight.size >= PRIME_MAX) {
        sendJson(res, 200, { ok: true, primed: false, reason: 'busy' })
        return true
      }
      primeInflight.add(key)
      try {
        const bytes = await primeStream(provider, id)
        if (bytes === -1) sendJson(res, 200, { ok: true, primed: true, cached: true })
        else sendJson(res, 200, { ok: true, primed: bytes > 0, bytes })
      } catch (err) {
        sendJson(res, 200, { ok: true, primed: false, reason: err instanceof Error ? err.message : 'prime failed' })
      } finally {
        primeInflight.delete(key)
      }
      return true
    }

    if (pathname === '/online/check-playable' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const provider = String(body.provider || '')
      const ids = Array.isArray(body.ids)
        ? body.ids.map((v) => String(v)).filter(Boolean).slice(0, 60)
        : []
      if (!isOnlineProvider(provider) || ids.length === 0) {
        fail(res, 400, 'BAD_REQUEST', '缺少 provider / ids')
        return true
      }
      const playable: Record<string, boolean> = {}
      for (let i = 0; i < ids.length; i += 6) {
        const slice = ids.slice(i, i + 6)
        await Promise.all(
          slice.map(async (id) => {
            try {
              const r = await resolveWithFallback(provider, id, '', '')
              playable[id] = r.url !== ''
            } catch {
              playable[id] = false
            }
          }),
        )
      }
      sendJson(res, 200, { ok: true, playable })
      return true
    }

    if (pathname === '/online/login/start' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const provider = String(body.provider || '')
      if (!isOnlineProvider(provider)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      try {
        const session = await deps.providerStore.session(provider)
        const rawMode = String(body.mode || body.method || 'qq')
        const mode = rawMode === 'wx' ? 'wx' : 'qq'
        const qr = await providers.loginStart(provider, session, mode)
        sendJson(res, 200, {
          ok: true,
          provider,
          mode,
          key: qr.key,
          token: qr.key,
          imageDataUrl: qr.imageDataUrl,
          qrDataUrl: qr.imageDataUrl,
          url: qr.url,
        })
      } catch (err) {
        fail(res, 502, 'LOGIN_START_FAILED', err instanceof Error ? err.message : '登录二维码获取失败')
      }
      return true
    }

    if (pathname === '/online/login/status' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const key = (params.get('key') || params.get('token') || '').trim()
      if (!isOnlineProvider(provider) || !key) {
        fail(res, 400, 'BAD_REQUEST', '缺少 provider / key')
        return true
      }
      try {
        const rawMode = String(params.get('mode') || params.get('method') || 'qq')
        const mode = rawMode === 'wx' ? 'wx' : 'qq'
        const result = await providers.loginStatus(provider, key, mode)
        if (result.status === 'success') {
          await deps.providerStore.setLogin(provider, {
            cookie: result.cookie || '',
            token: result.token || '',
            mid: result.device?.mid || '',
            dfid: result.device?.dfid || '',
            guid: result.device?.guid || '',
            userid: result.userid || 0,
            nickname: result.nickname || '',
            vip_type: result.vipType || '',
            vip_token: result.vipToken || '',
            vip_level: result.vipLevel ? String(result.vipLevel) : '',
          })
          clearSwrPrefix(`swr:my-playlists:${provider}`)
          clearSwrPrefix(`swr:discover:${provider}:`)
          clearSwrPrefix(`swr:playlist-songs:${provider}:`)
          if (provider === 'kugou') {
            kugouProfileTried = false
            providers.invalidateKugouCache()
          }
        }
        sendJson(res, 200, {
          ok: true,
          status: result.status === 'success' ? 'confirmed' : result.status,
          rawStatus: result.status,
          nickname: result.nickname || '',
        })
      } catch (err) {
        fail(res, 502, 'LOGIN_STATUS_FAILED', err instanceof Error ? err.message : '登录状态查询失败')
      }
      return true
    }

    if (pathname === '/online/logout' && method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await readJson(req)
      } catch {
        fail(res, 400, 'BAD_JSON', '请求体不是合法 JSON')
        return true
      }
      const provider = String(body.provider || '')
      if (!isOnlineProvider(provider)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      await deps.providerStore.clear(provider)
      clearSwrPrefix(`swr:my-playlists:${provider}`)
      clearSwrPrefix(`swr:discover:${provider}:`)
      clearSwrPrefix(`swr:playlist-songs:${provider}:`)
      if (provider === 'kugou') {
        kugouProfileTried = false
        providers.invalidateKugouCache()
      }
      sendJson(res, 200, { ok: true })
      return true
    }

    if (pathname === '/online/cover' && method === 'GET') {
      const target = (params.get('url') || '').trim()
      let parsed: URL | null = null
      try {
        parsed = new URL(target)
      } catch {
        parsed = null
      }
      if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
        fail(res, 400, 'BAD_URL', '非法图片地址')
        return true
      }
      if (!isAllowedCoverHost(parsed.hostname)) {
        fail(res, 400, 'BAD_URL', '不支持的图片域名')
        return true
      }
      const cacheKey = createHash('sha1').update(parsed.toString()).digest('hex')
      try {
        const cached = await deps.onlineCache.readAsset(cacheKey)
        if (cached) {
          res.writeHead(200, {
            'content-type': cached.contentType,
            'cache-control': 'public, max-age=604800',
            'content-length': cached.size,
          })
          pipeFile(createReadStream(cached.file), req, res)
          return true
        }
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 10_000)
        let currentUrl = parsed
        let upstream: Response | null = null
        try {
          for (let hops = 0; hops < 4; hops += 1) {
            if (
              (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') ||
              !isAllowedCoverHost(currentUrl.hostname)
            ) {
              fail(res, 400, 'BAD_URL', '不支持的图片域名')
              return true
            }
            upstream = await fetch(currentUrl.toString(), {
              redirect: 'manual',
              signal: controller.signal,
              headers: { 'User-Agent': ONLINE_UA, Referer: coverRefererFor(currentUrl.hostname) },
            })
            if (upstream.status >= 300 && upstream.status < 400) {
              const nextLoc = upstream.headers.get('location')
              if (!nextLoc) break
              currentUrl = new URL(nextLoc, currentUrl)
              continue
            }
            break
          }
        } finally {
          clearTimeout(timer)
        }
        if (!upstream || !upstream.ok) {
          fail(res, 502, 'COVER_FAILED', `HTTP ${upstream ? upstream.status : 0}`)
          return true
        }
        const contentType = String(upstream.headers.get('content-type') || '').toLowerCase()
        if (!contentType.startsWith('image/')) {
          fail(res, 502, 'COVER_FAILED', '封面不是图片')
          return true
        }
        const buffer = Buffer.from(await upstream.arrayBuffer())
        if (buffer.length > 8 * 1024 * 1024) {
          fail(res, 502, 'COVER_FAILED', '封面超过 8MB')
          return true
        }
        res.writeHead(200, {
          'content-type': contentType.split(';')[0]!.trim(),
          'cache-control': 'public, max-age=86400',
          'content-length': buffer.length,
        })
        res.end(buffer)
        if (buffer.length >= 256) {
          const ext = contentType.includes('png')
            ? 'png'
            : contentType.includes('webp')
              ? 'webp'
              : contentType.includes('gif')
                ? 'gif'
                : 'jpg'
          void deps.onlineCache.writeAsset(cacheKey, buffer, ext)
        }
      } catch (err) {
        fail(res, 502, 'COVER_FAILED', err instanceof Error ? err.message : '封面代理失败')
      }
      return true
    }

    if (pathname === '/online/cache' && method === 'GET') {
      const cache = await deps.onlineCache.stats()
      sendJson(res, 200, { ok: true, ...cache, cache })
      return true
    }

    if (pathname === '/online/cache' && method === 'POST') {
      const removed = await deps.onlineCache.clear()
      const cache = await deps.onlineCache.stats()
      sendJson(res, 200, { ok: true, removed, cache })
      return true
    }

    if (pathname === '/online/cache/list' && method === 'GET') {
      const [songs, cache] = await Promise.all([deps.onlineCache.listSongs(), deps.onlineCache.stats()])
      sendJson(res, 200, { ok: true, songs, items: songs, cache })
      return true
    }

    if (pathname === '/online/cache/remove' && method === 'POST') {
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
      sendJson(res, 200, { ok: true, removed: await deps.onlineCache.removeSong(provider, id) })
      return true
    }

    if (pathname === '/online/cache/meta' && method === 'POST') {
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
      const existing = (await deps.onlineCache.readMeta<Record<string, unknown>>(provider, id, 'info')) || {}
      await deps.onlineCache.writeMeta(provider, id, 'info', {
        ...existing,
        title: String(body.title || existing.title || ''),
        artist: String(body.artist || existing.artist || ''),
        album: String(body.album || existing.album || ''),
        coverUrl: String(body.coverUrl || existing.coverUrl || ''),
        at: Date.now(),
      })
      sendJson(res, 200, { ok: true })
      return true
    }

    if (pathname === '/online/cache/status' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      const ids = (params.get('ids') || '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
        .slice(0, 200)
      if (!isOnlineProvider(provider)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      const cfg = await deps.settings.read()
      const result = await deps.onlineCache.batchStatus(provider, ids, cfg.onlineQuality)
      sendJson(res, 200, { ok: true, ...result })
      return true
    }

    if (pathname === '/online/like-levels' && method === 'GET') {
      const provider = (params.get('provider') || '').trim()
      if (!isOnlineProvider(provider)) {
        fail(res, 400, 'BAD_PROVIDER', '未知平台')
        return true
      }
      sendJson(res, 200, { ok: true, provider, levels: deps.userState.getLikeLevelsMap(provider) })
      return true
    }

    if (pathname === '/online/like-levels' && method === 'POST') {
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
      const level = deps.userState.setLikeLevel(makeOnlineKey(provider, id), Number(body.level) || 0, body.meta)
      sendJson(res, 200, { ok: true, provider, id, level })
      return true
    }

    return false
  }
}
