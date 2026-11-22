/**
 * DeepSeek Harness AI Tool Suite for DSH Sonic Space (5 focused tools).
 *
 * Security boundary (confirmed by user):
 * - Query / Playback / Queue & Hybrid Playlist Curation -> auto-executable.
 * - Mutating local audio tags or trashing local files -> read-only diagnostics only;
 *   actual file writes/deletions require explicit UI confirmation.
 */

import type { OnlineProvider, PlayLoop, PlayOrder, TrackSource, UnifiedTrack } from '../../shared/types.ts'
import { isOnlineProvider, toMetaSnapshot } from '../../shared/track.ts'
import type { SettingsStore } from '../storage/settings.ts'
import type { ProviderStore } from '../storage/provider-store.ts'
import type { LibraryService } from '../services/library.ts'
import type { UserStateService } from '../services/user-state.ts'
import type { PlaylistService } from '../services/playlists.ts'
import type { ControlBridgeService } from '../services/control-bridge.ts'
import * as providers from '../providers/registry.ts'

export interface ToolsDeps {
  settings: SettingsStore
  providerStore: ProviderStore
  library: LibraryService
  userState: UserStateService
  playlists: PlaylistService
  control: ControlBridgeService
}

interface ToolRegistryLike {
  register: (def: Record<string, unknown>, opts?: Record<string, unknown>) => (() => void) | void
}

interface SystemPromptLike {
  section: (def: { name: string; order: number; text: string }) => void
}

interface CordisContextLike {
  get?: (name: string) => unknown
  effect: (fn: () => (() => void) | void, label?: string) => void
}

export function registerMusicTools(ctx: CordisContextLike, deps: ToolsDeps): void {
  const tools = typeof ctx.get === 'function' ? (ctx.get('tools') as ToolRegistryLike | undefined) : undefined
  if (tools && typeof tools.register === 'function') {
    // 1) music_state: read-only player + environment snapshot
    ctx.effect(() => {
      const dispose = tools.register(
        {
          name: 'music_state',
          description:
            'Inspect current music playback state (playing track, queue length, volume, loop/order mode, sleep timer) and available sources/login status.',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (res: Record<string, unknown>) => [{ type: 'text', text: JSON.stringify(res) }],
          },
          async execute() {
            const [config, providerSummary, runtime] = await Promise.all([
              deps.settings.read(),
              deps.providerStore.summary(),
              deps.control.queryState(),
            ])
            return {
              ok: true,
              runtime,
              enabledSources: config.onlineSources,
              onlineQuality: config.onlineQuality,
              providers: providerSummary,
              userPlaylists: deps.playlists.list().map((p) => ({ id: p.id, name: p.name, count: p.trackCount })),
            }
          },
        },
        {},
      )
      return typeof dispose === 'function' ? dispose : () => {}
    }, 'music-tool-state')

    // 2) music_search: search local library, favorites, or online providers before playing
    ctx.effect(() => {
      const dispose = tools.register(
        {
          name: 'music_search',
          description:
            'Search songs across the local library, liked songs (1-3 hearts), or enabled online providers (kugou/netease/qq). Always prefer searching first so you can pick the exact right track.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Song title, artist, album, or keyword.' },
              source: {
                type: 'string',
                enum: ['auto', 'local', 'kugou', 'netease', 'qq', 'liked'],
                description: 'Search target; "auto" searches local + default enabled online source.',
              },
              likeLevel: { type: 'number', description: 'Optional 1-3 heart filter when source is "liked".' },
              limit: { type: 'number', description: 'Max candidates to return (default 10, max 25).' },
            },
            additionalProperties: false,
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (res: Record<string, unknown>) => [
              { type: 'text', text: `music_search: ${Array.isArray(res?.tracks) ? res.tracks.length : 0} results` },
            ],
          },
          async execute(rawArgs: Record<string, unknown>) {
            const query = String(rawArgs?.query || '').trim()
            const source = String(rawArgs?.source || 'auto')
            const limit = Math.max(1, Math.min(25, Number(rawArgs?.limit) || 10))
            const config = await deps.settings.read()
            const out: UnifiedTrack[] = []

            if (source === 'liked') {
              const lvl = Number(rawArgs?.likeLevel) || 0
              const liked = deps.userState.listLiked({ level: lvl as 0 | 1 | 2 | 3 })
              const q = query.toLowerCase()
              const filtered = q
                ? liked.filter(
                    (t) =>
                      t.title.toLowerCase().includes(q) ||
                      t.artist.toLowerCase().includes(q) ||
                      t.album.toLowerCase().includes(q),
                  )
                : liked
              out.push(...filtered.slice(0, limit))
            } else {
              if (source === 'local' || source === 'auto') {
                const scan = await deps.library.scan()
                const q = query.toLowerCase()
                const matched = q
                  ? scan.tracks.filter(
                      (t) =>
                        t.title.toLowerCase().includes(q) ||
                        t.artist.toLowerCase().includes(q) ||
                        t.album.toLowerCase().includes(q) ||
                        (t.py && t.py.includes(q)) ||
                        (t.pyf && t.pyf.includes(q)),
                    )
                  : scan.tracks
                out.push(...matched.slice(0, source === 'local' ? limit : Math.ceil(limit / 2)))
              }
              const targetProvider: OnlineProvider | null = isOnlineProvider(source)
                ? source
                : source === 'auto'
                  ? config.onlineSources[0] ?? 'kugou'
                  : null
              if (targetProvider && query) {
                try {
                  const cookie = await deps.providerStore.cookie(targetProvider)
                  const online = await providers.search(targetProvider, query, cookie)
                  out.push(...online.slice(0, limit - out.length))
                } catch {
                  // Partial search still succeeds with local results.
                }
              }
            }

            return {
              ok: true,
              query,
              tracks: out.slice(0, limit).map((t) => ({
                key: t.key,
                source: t.source,
                title: t.title,
                artist: t.artist,
                album: t.album,
                durationSec: t.durationSec,
                likeLevel: t.likeLevel,
                plays: t.plays,
                vip: t.quality?.hint === 'VIP',
              })),
            }
          },
        },
        {},
      )
      return typeof dispose === 'function' ? dispose : () => {}
    }, 'music-tool-search')

    // 3) music_control: instant SSE playback control with execution ack
    ctx.effect(() => {
      const dispose = tools.register(
        {
          name: 'music_control',
          description:
            'Control playback immediately via persistent SSE (works even when the user is on the conversation page). Supports play (by query/source), pause, resume, next, previous, seek, set_volume (0-1), set_mode, insert_next, enqueue, and sleep_timer.',
          parameters: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: [
                  'play',
                  'pause',
                  'resume',
                  'toggle',
                  'next',
                  'previous',
                  'seek',
                  'set_volume',
                  'set_mode',
                  'insert_next',
                  'enqueue',
                  'sleep_timer',
                ],
              },
              query: { type: 'string', description: 'Song title/artist to search and play/enqueue.' },
              source: { type: 'string', enum: ['local', 'kugou', 'netease', 'qq'] },
              positionSec: { type: 'number', description: 'Target seconds for seek.' },
              volume: { type: 'number', description: '0.0 to 1.0 for set_volume.' },
              loop: { type: 'string', enum: ['all', 'one', 'none'] },
              order: { type: 'string', enum: ['list', 'random'] },
              minutes: { type: 'number', description: 'Sleep/focus timer minutes (0 disables).' },
            },
            required: ['action'],
            additionalProperties: false,
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (res: Record<string, unknown>) => [
              { type: 'text', text: res?.ok ? `music_control ok: ${String(res?.message ?? 'done')}` : `music_control: ${String(res?.message ?? 'failed')}` },
            ],
          },
          async execute(rawArgs: Record<string, unknown>) {
            const action = String(rawArgs?.action || '') as
              | 'play'
              | 'pause'
              | 'resume'
              | 'toggle'
              | 'next'
              | 'previous'
              | 'seek'
              | 'set_volume'
              | 'set_mode'
              | 'insert_next'
              | 'enqueue'
              | 'sleep_timer'
            const query = String(rawArgs?.query || '').trim()
            const config = await deps.settings.read()
            const requestedSource = rawArgs?.source as TrackSource | undefined
            const effectiveSource: TrackSource = requestedSource || config.onlineSources[0] || 'local'

            // For play / insert_next / enqueue with a query, resolve real tracks on the Host first!
            if ((action === 'play' || action === 'insert_next' || action === 'enqueue') && query) {
              let resolved: UnifiedTrack[] = []
              if (effectiveSource === 'local') {
                const scan = await deps.library.scan()
                const q = query.toLowerCase()
                resolved = scan.tracks
                  .filter(
                    (t) =>
                      t.title.toLowerCase().includes(q) ||
                      t.artist.toLowerCase().includes(q) ||
                      t.album.toLowerCase().includes(q) ||
                      (t.py && t.py.includes(q)),
                  )
                  .slice(0, 30)
              } else {
                const cookie = await deps.providerStore.cookie(effectiveSource)
                resolved = (await providers.search(effectiveSource, query, cookie)).slice(0, 30)
              }
              if (resolved.length === 0) {
                return { ok: false, message: `在 ${effectiveSource} 中未找到与「${query}」匹配的歌曲` }
              }
              const ack = await deps.control.dispatch({
                action: action === 'play' ? 'play_tracks' : action,
                tracks: action === 'play' ? resolved : [resolved[0]!],
                startIndex: 0,
              })
              return {
                ok: ack.ok,
                message: ack.message || (ack.ok ? `已开始：${resolved[0]!.title} - ${resolved[0]!.artist}` : '执行失败'),
                matched: toMetaSnapshot(resolved[0]!),
                state: ack.state,
              }
            }

            const ack = await deps.control.dispatch({
              action,
              query,
              source: requestedSource,
              positionSec: rawArgs?.positionSec !== undefined ? Number(rawArgs.positionSec) : undefined,
              volume: rawArgs?.volume !== undefined ? Number(rawArgs.volume) : undefined,
              loop: rawArgs?.loop as PlayLoop | undefined,
              order: rawArgs?.order as PlayOrder | undefined,
              minutes: rawArgs?.minutes !== undefined ? Number(rawArgs.minutes) : undefined,
            })
            return ack
          },
        },
        {},
      )
      return typeof dispose === 'function' ? dispose : () => {}
    }, 'music-tool-control')

    // 4) music_curate: assemble themed queue and optionally save as hybrid playlist
    ctx.effect(() => {
      const dispose = tools.register(
        {
          name: 'music_curate',
          description:
            'Curate a listening queue or save a new hybrid playlist (mixing local and online tracks) by searching keywords, liked tracks, or top-played tracks, then optionally start playing immediately.',
          parameters: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Playlist name if saveAsPlaylist is true.' },
              queries: {
                type: 'array',
                items: { type: 'string' },
                description: 'List of song/artist/mood queries to gather tracks from (max 15).',
              },
              source: { type: 'string', enum: ['auto', 'local', 'kugou', 'netease', 'qq', 'liked'] },
              saveAsPlaylist: { type: 'boolean', description: 'Persist the curated list as a hybrid user playlist.' },
              playNow: { type: 'boolean', description: 'Start playing the curated queue immediately (default true).' },
            },
            required: ['queries'],
            additionalProperties: false,
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (res: Record<string, unknown>) => [
              { type: 'text', text: `music_curate: ${Number(res?.count || 0)} tracks` },
            ],
          },
          async execute(rawArgs: Record<string, unknown>) {
            const queries = Array.isArray(rawArgs?.queries)
              ? rawArgs.queries.map((q) => String(q || '').trim()).filter(Boolean).slice(0, 15)
              : []
            if (queries.length === 0) return { ok: false, message: 'queries 不能为空' }
            const config = await deps.settings.read()
            const source = String(rawArgs?.source || 'auto')
            const targetProvider: OnlineProvider = isOnlineProvider(source)
              ? source
              : config.onlineSources[0] || 'kugou'

            const picked: UnifiedTrack[] = []
            const seen = new Set<string>()
            const localScan = source === 'local' || source === 'auto' ? await deps.library.scan() : null
            const cookie = source !== 'local' && source !== 'liked' ? await deps.providerStore.cookie(targetProvider) : ''

            for (const q of queries) {
              const lower = q.toLowerCase()
              let match: UnifiedTrack | undefined
              if (source === 'liked') {
                match = deps.userState
                  .listLiked()
                  .find((t) => t.title.toLowerCase().includes(lower) || t.artist.toLowerCase().includes(lower))
              } else if (localScan) {
                match = localScan.tracks.find(
                  (t) =>
                    t.title.toLowerCase().includes(lower) ||
                    t.artist.toLowerCase().includes(lower) ||
                    (t.py && t.py.includes(lower)),
                )
              }
              if (!match && source !== 'local' && source !== 'liked') {
                try {
                  const res = await providers.search(targetProvider, q, cookie)
                  match = res[0]
                } catch {
                  // Skip failed query.
                }
              }
              if (match && !seen.has(match.key)) {
                seen.add(match.key)
                picked.push(match)
              }
            }

            if (picked.length === 0) return { ok: false, message: '未找到任何可加入队列的曲目' }

            let savedPlaylist = null
            if (rawArgs?.saveAsPlaylist === true) {
              savedPlaylist = deps.playlists.create(String(rawArgs?.name || 'AI 策展歌单'), {
                items: picked.map((t) => ({ key: t.key, meta: toMetaSnapshot(t) })),
              })
            }

            let playbackAck = null
            if (rawArgs?.playNow !== false) {
              playbackAck = await deps.control.dispatch({
                action: 'play_tracks',
                tracks: picked,
                startIndex: 0,
              })
            }

            return {
              ok: true,
              count: picked.length,
              tracks: picked.map((t) => `${t.title} - ${t.artist} (${t.source})`),
              playlist: savedPlaylist ? { id: savedPlaylist.id, name: savedPlaylist.name } : null,
              playback: playbackAck,
            }
          },
        },
        {},
      )
      return typeof dispose === 'function' ? dispose : () => {}
    }, 'music-tool-curate')

    // 5) music_library_assist: read-only diagnostics for local library hygiene
    ctx.effect(() => {
      const dispose = tools.register(
        {
          name: 'music_library_assist',
          description:
            'Read-only diagnostics for the local music library: find tracks missing artist/album/cover metadata, detect duplicate tracks, and summarize top listening stats. Never modifies or deletes files directly.',
          parameters: {
            type: 'object',
            properties: {
              check: {
                type: 'string',
                enum: ['summary', 'missing_meta', 'duplicates', 'stats'],
                description: 'Which diagnostic report to run.',
              },
              range: { type: 'string', enum: ['week', 'month', 'year', 'all'] },
            },
            additionalProperties: false,
          },
          output: {
            schema: { type: 'object', additionalProperties: true },
            render: (res: Record<string, unknown>) => [{ type: 'text', text: JSON.stringify(res).slice(0, 500) }],
          },
          async execute(rawArgs: Record<string, unknown>) {
            const check = String(rawArgs?.check || 'summary')
            if (check === 'stats') {
              const range = (rawArgs?.range as 'week' | 'month' | 'year' | 'all') || 'week'
              const summary = deps.userState.summarizeStats(range)
              return {
                ok: true,
                range,
                totals: summary.totals,
                topTracks: summary.rows.slice(0, 10).map((r) => ({
                  title: r.title,
                  artist: r.artist,
                  source: r.source,
                  plays: r.plays,
                  minutes: Math.round(r.playSeconds / 60),
                })),
                topArtists: summary.topArtists.slice(0, 8),
              }
            }
            const scan = await deps.library.scan()
            const missingMeta = scan.tracks.filter((t) => !t.artist || !t.album || !t.hasCover)
            const dupBuckets = new Map<string, UnifiedTrack[]>()
            for (const t of scan.tracks) {
              const sig = `${t.title.toLowerCase().trim()}|${t.artist.toLowerCase().trim()}|${Math.round(t.durationSec / 2)}`
              const arr = dupBuckets.get(sig) ?? []
              arr.push(t)
              dupBuckets.set(sig, arr)
            }
            const duplicateGroups = Array.from(dupBuckets.values()).filter((g) => g.length > 1)
            if (check === 'missing_meta') {
              return {
                ok: true,
                count: missingMeta.length,
                samples: missingMeta.slice(0, 25).map((t) => ({
                  title: t.title,
                  artist: t.artist,
                  album: t.album,
                  hasCover: t.hasCover,
                  path: t.path,
                })),
              }
            }
            if (check === 'duplicates') {
              return {
                ok: true,
                groupCount: duplicateGroups.length,
                groups: duplicateGroups.slice(0, 15).map((g) =>
                  g.map((t) => ({ title: t.title, artist: t.artist, bitrate: t.quality?.bitrate, path: t.path })),
                ),
              }
            }
            return {
              ok: true,
              totalLocalTracks: scan.tracks.length,
              missingMetaCount: missingMeta.length,
              duplicateGroupCount: duplicateGroups.length,
              note: '如需批量修复标签或清理重复文件，请在音乐面板 UI 中确认执行。',
            }
          },
        },
        {},
      )
      return typeof dispose === 'function' ? dispose : () => {}
    }, 'music-tool-library-assist')
  }

  const systemPrompt =
    typeof ctx.get === 'function' ? (ctx.get('systemPrompt') as SystemPromptLike | undefined) : undefined
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    ctx.effect(() => {
      systemPrompt.section({
        name: 'tool:music-sonic-space',
        order: 117,
        text: '音乐伴侣（DSH Sonic Space）：可用 music_state 查看当前播控与来源、music_search 检索本地与在线（默认酷狗为主）曲目、music_control 通过常驻通道即时控播（切歌/调音量/定时/插播，对话页同样即时生效）、music_curate 组建场景队列或保存跨源混合歌单、music_library_assist 诊断曲库与统计。点歌前建议优先搜索确认准确曲目；本地音频标签写回与删重仅提示用户在面板确认。',
      })
      return () => {}
    }, 'music-sonic-space-prompt')
  }
}
