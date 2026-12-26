import { describe, expect, it } from 'vitest'
import http from 'node:http'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMusicDatabase } from '../src/host/storage/db.ts'
import { createSettings } from '../src/host/storage/settings.ts'
import { createProviderStore } from '../src/host/storage/provider-store.ts'
import { createSseHub } from '../src/host/http/sse.ts'
import { createControlBridge } from '../src/host/services/control-bridge.ts'
import { createUserStateService } from '../src/host/services/user-state.ts'
import { createPlaylistService } from '../src/host/services/playlists.ts'
import { createLibraryService } from '../src/host/services/library.ts'
import { createOnlineCacheService } from '../src/host/services/online-cache.ts'
import { createMusicRouter } from '../src/host/http/router.ts'
import { registerMusicTools } from '../src/host/tools/index.ts'
import { makeLocalKey, makeOnlineKey } from '../src/shared/track.ts'

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-music-v2-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('Phase 1 Host: SQLite migration, hybrid playlists, cache, SSE & AI tools', () => {
  it('migrates legacy v0.11 JSON files into music.db without losing data and backs them up', async () => {
    await withTempDir(async (dir) => {
      const musicDir = join(dir, 'music')
      await mkdir(musicDir, { recursive: true })
      const now = Date.now()
      const today = new Date(now).toISOString().slice(0, 10)

      await writeFile(
        join(musicDir, 'stats.json'),
        JSON.stringify({
          version: 2,
          tracks: {
            '/music/a.flac': {
              addedAt: now - 10_000,
              plays: 4,
              playSeconds: 820.5,
              lastPlayedAt: now,
              lastPositionSec: 45.2,
              lyricOffsetMs: -500,
              days: { [today]: { plays: 2, seconds: 400, lastAt: now } },
            },
          },
        }),
      )
      await writeFile(
        join(musicDir, 'play-counts.json'),
        JSON.stringify({
          kugou: {
            h123: {
              plays: 9,
              seconds: 1800,
              lastAt: now,
              days: { [today]: { plays: 3, seconds: 600 } },
              meta: { title: '晴天', artist: '周杰伦', album: '叶惠美', coverUrl: 'https://imge.kugou.com/a.jpg' },
            },
          },
        }),
      )
      await writeFile(
        join(musicDir, 'favorites.json'),
        JSON.stringify({ version: 1, favorites: { '/music/a.flac': now - 5000 } }),
      )
      await writeFile(
        join(musicDir, 'like-levels.json'),
        JSON.stringify({ kugou: { h123: 3 } }),
      )
      await writeFile(
        join(musicDir, 'playlists.json'),
        JSON.stringify({
          playlists: [{ id: 'pl-1', name: '收藏精选', trackPaths: ['/music/a.flac'], createdAt: now, updatedAt: now }],
        }),
      )
      await writeFile(
        join(musicDir, 'playback.json'),
        JSON.stringify({
          queue: ['online:kugou:h123', '/music/a.flac'],
          index: 0,
          positionSec: 32,
          durationSec: 269,
          loop: 'all',
          order: 'list',
          onlineMeta: {
            'online:kugou:h123': { title: '晴天', artist: '周杰伦', album: '叶惠美', durationSec: 269, onlineProvider: 'kugou' },
          },
        }),
      )

      const db = createMusicDatabase({ dir: musicDir })
      try {
        // Verify backups exist
        expect((await stat(join(musicDir, 'backup-v0.11', 'stats.json'))).isFile()).toBe(true)
        expect((await stat(join(musicDir, 'backup-v0.11', 'like-levels.json'))).isFile()).toBe(true)

        const userState = createUserStateService(db)
        const playlists = createPlaylistService(db, userState)

        const localState = userState.getState(makeLocalKey('/music/a.flac'))
        expect(localState?.plays).toBe(4)
        expect(localState?.likeLevel).toBe(1)
        expect(localState?.lyricOffsetMs).toBe(-500)
        expect(localState?.lastPositionSec).toBe(45.2)

        const onlineState = userState.getState(makeOnlineKey('kugou', 'h123'))
        expect(onlineState?.plays).toBe(9)
        expect(onlineState?.likeLevel).toBe(3)
        expect(onlineState?.meta.title).toBe('晴天')

        const stats = userState.summarizeStats('all')
        expect(stats.totals.plays).toBe(13)
        expect(stats.rows.length).toBe(2)

        const pls = playlists.list()
        expect(pls.length).toBe(1)
        expect(pls[0]!.name).toBe('收藏精选')
        expect(pls[0]!.trackKeys).toEqual([makeLocalKey('/music/a.flac')])

        const pb = userState.readPlayback()
        expect(pb?.queue).toEqual(['online:kugou:h123', makeLocalKey('/music/a.flac')])
        expect(pb?.meta['online:kugou:h123']?.title).toBe('晴天')
      } finally {
        db.close()
      }
    })
  })

  it('supports hybrid playlists, unified 3-heart likes, history, SSE control ack & HTTP security', async () => {
    await withTempDir(async (dir) => {
      const settings = createSettings({ dshHome: dir })
      const musicDb = createMusicDatabase({ dir: settings.dir })
      const providerStore = createProviderStore({ dir: settings.dir })
      const sse = createSseHub()
      const control = createControlBridge(sse)
      const userState = createUserStateService(musicDb)
      const playlists = createPlaylistService(musicDb, userState)
      const library = createLibraryService({ getSettings: settings.read, musicDb, userState, dataDir: settings.dir })
      const onlineCache = createOnlineCacheService({ dir: settings.dir, musicDb, sse })

      // Seed one cached online audio file for Range 206/416 testing
      const payload = Buffer.alloc(4096)
      for (let i = 0; i < payload.length; i += 1) payload[i] = i % 256
      await onlineCache.store('kugou', 'cached1', payload, 'audio/mpeg', { requestedQuality: 'high' })

      const handler = createMusicRouter({
        settings,
        providerStore,
        library,
        onlineCache,
        userState,
        playlists,
        control,
        sse,
      })
      const server = http.createServer((req, res) => {
        void handler(req, res)
      })
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      const port = (server.address() as { port: number }).port
      const base = `http://127.0.0.1:${port}`

      try {
        // 1) Default config has kugou enabled
        const cfgRes = await (await fetch(`${base}/music/config`)).json()
        expect(cfgRes.ok).toBe(true)
        expect(cfgRes.config.onlineSources).toEqual(['kugou'])

        // 2) Hybrid playlist with both local + online tracks
        const plCreate = await (
          await fetch(`${base}/music/playlists`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              name: '深夜写代码',
              items: [
                { key: 'online:kugou:h1', meta: { title: '晴天', artist: '周杰伦', durationSec: 269 } },
                { key: 'local:/music/demo.flac', meta: { title: 'Demo', artist: 'Local', durationSec: 180 } },
              ],
            }),
          })
        ).json()
        expect(plCreate.ok).toBe(true)
        expect(plCreate.playlist.trackCount).toBe(2)
        expect(plCreate.playlist.tracks[0].title).toBe('晴天')

        // 3) Unified 3-heart like for local & online
        const likeRes = await (
          await fetch(`${base}/music/likes`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key: 'online:kugou:h1', level: 3, meta: { title: '晴天', artist: '周杰伦' } }),
          })
        ).json()
        expect(likeRes.level).toBe(3)
        const likedList = await (await fetch(`${base}/music/likes?level=3`)).json()
        expect(likedList.tracks.length).toBe(1)

        // 4) Range 206 & 416 + X-Music-Cache: hit
        const r206 = await fetch(`${base}/music/online/stream?provider=kugou&id=cached1`, {
          headers: { Range: 'bytes=0-9' },
        })
        expect(r206.status).toBe(206)
        expect(r206.headers.get('x-music-cache')).toBe('hit')
        expect(r206.headers.get('content-range')).toBe('bytes 0-9/4096')
        expect((await r206.arrayBuffer()).byteLength).toBe(10)

        const r416 = await fetch(`${base}/music/online/stream?provider=kugou&id=cached1`, {
          headers: { Range: 'bytes=99999-' },
        })
        expect(r416.status).toBe(416)

        // 5) Cover SSRF blocked
        const ssrf = await fetch(`${base}/music/online/cover?url=${encodeURIComponent('http://127.0.0.1/secret.jpg')}`)
        expect(ssrf.status).toBe(400)

        // 6) SSE bidirectional AI control command + ACK
        const registeredTools = new Map<string, { execute: (args: Record<string, unknown>) => Promise<unknown> }>()
        registerMusicTools(
          {
            get: (name) =>
              name === 'tools'
                ? {
                    register: (def: { name: string; execute: (args: Record<string, unknown>) => Promise<unknown> }) => {
                      registeredTools.set(def.name, def)
                      return () => {}
                    },
                  }
                : undefined,
            effect: (fn) => {
              fn()
            },
          },
          { settings, providerStore, library, userState, playlists, control },
        )
        expect(registeredTools.size).toBe(5)

        // Connect SSE client
        const sseAbort = new AbortController()
        const sseRes = await fetch(`${base}/music/events`, { signal: sseAbort.signal })
        expect(sseRes.status).toBe(200)
        const reader = sseRes.body!.getReader()
        const decoder = new TextDecoder()

        // Read initial connected event
        const firstChunk = await reader.read()
        expect(decoder.decode(firstChunk.value)).toContain('event: connected')

        // Invoke music_control(pause) from Agent tool and ack from SSE consumer!
        const toolPromise = registeredTools.get('music_control')!.execute({ action: 'pause' })
        const cmdChunk = await reader.read()
        const text = decoder.decode(cmdChunk.value)
        const dataLine = text.split('\n').find((l) => l.startsWith('data: '))!
        const evt = JSON.parse(dataLine.slice(6)) as { command: { cmdId: string; action: string } }
        expect(evt.command.action).toBe('pause')

        await fetch(`${base}/music/control/ack`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cmdId: evt.command.cmdId, ok: true, message: '已暂停' }),
        })

        const toolRes = (await toolPromise) as { ok: boolean; message: string }
        expect(toolRes.ok).toBe(true)
        expect(toolRes.message).toBe('已暂停')
        sseAbort.abort()
      } finally {
        control.dispose()
        sse.closeAll()
        musicDb.close()
        await new Promise<void>((r) => server.close(() => r()))
      }
    })
  })

  it('persists trash restore cleanly', async () => {
    await withTempDir(async (dir) => {
      const rootDir = join(dir, 'music-files')
      await mkdir(rootDir, { recursive: true })
      const sample = join(rootDir, 'test.mp3')
      await writeFile(sample, Buffer.alloc(2048, 5))

      const settings = createSettings({ dshHome: dir, seed: { roots: [rootDir] } })
      const musicDb = createMusicDatabase({ dir: settings.dir })
      const userState = createUserStateService(musicDb)
      const library = createLibraryService({ getSettings: settings.read, musicDb, userState, dataDir: settings.dir })
      try {
        const trashed = await library.moveToTrash([sample])
        expect(trashed.moved).toEqual([sample])
        const list = await library.listTrash()
        expect(list.length).toBe(1)
        const restored = await library.restoreFromTrash(list[0]!.name)
        expect(restored.ok).toBe(true)
        expect((await readFile(sample)).length).toBe(2048)
      } finally {
        musicDb.close()
      }
    })
  })

  it('built lib/index.js ESM bundle boots Cordis plugin, serves HTTP & registers all 5 AI tools', async () => {
    await withTempDir(async (dir) => {
      const prevDshHome = process.env.DSH_HOME
      process.env.DSH_HOME = dir
      const mod = (await import('../lib/index.js')) as {
        name: string
        inject: string[]
        apply: (ctx: Record<string, unknown>, config?: Record<string, unknown>) => void
      }

      expect(mod.name).toBe('music')
      expect(mod.inject).toEqual(['webServer'])

      let mountedHandler: ((req: http.IncomingMessage, res: http.ServerResponse) => void) | null = null
      const toolNames: string[] = []
      const disposers: Array<() => void> = []

      const fakeCtx = {
        webServer: {
          register(spec: { kind: string; path: string; handler: (req: http.IncomingMessage, res: http.ServerResponse) => void }) {
            expect(spec.kind).toBe('prefix')
            expect(spec.path).toBe('/music')
            mountedHandler = spec.handler
            return () => {
              mountedHandler = null
            }
          },
        },
        effect(fn: () => void | (() => void)) {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
        },
        get(service: string) {
          if (service === 'tools') {
            return {
              register(def: { name: string }) {
                toolNames.push(def.name)
                return () => {}
              },
            }
          }
          if (service === 'systemPrompt') {
            return {
              register() {
                return () => {}
              },
            }
          }
          return null
        },
      }

      mod.apply(fakeCtx)
      expect(mountedHandler).toBeTruthy()
      expect(toolNames.sort()).toEqual([
        'music_control',
        'music_curate',
        'music_library_assist',
        'music_search',
        'music_state',
      ])

      const server = http.createServer((req, res) => {
        mountedHandler?.(req, res)
      })
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      const port = (server.address() as { port: number }).port
      try {
        const res = await (await fetch(`http://127.0.0.1:${port}/music/config`)).json()
        expect(res.ok).toBe(true)
        expect(res.config.onlineSources).toEqual(['kugou'])
      } finally {
        await new Promise<void>((r) => server.close(() => r()))
        for (const fn of disposers) fn()
        if (prevDshHome === undefined) delete process.env.DSH_HOME
        else process.env.DSH_HOME = prevDshHome
      }
    })
  })

  it('rejects poisoned empty cloud playlist cache and returns 401 AUTH_EXPIRED without overwriting valid cache', async () => {
    await withTempDir(async (dir) => {
      const settings = createSettings({ dshHome: dir })
      const musicDb = createMusicDatabase({ dir: settings.dir })
      const providerStore = createProviderStore({ dir: settings.dir })
      const sse = createSseHub()
      const control = createControlBridge(sse)
      const userState = createUserStateService(musicDb)
      const playlists = createPlaylistService(musicDb, userState)
      const library = createLibraryService({ getSettings: settings.read, musicDb, userState, dataDir: settings.dir })
      const onlineCache = createOnlineCacheService({ dir: settings.dir, musicDb, sse })

      // Seed my-playlists metadata claiming playlist id=2 has 100 tracks, plus a poisoned 0-song cache
      musicDb.setKv('swr:my-playlists:kugou', {
        data: [{ provider: 'kugou', id: '2', name: '我喜欢', cover: '', trackCount: 100, creator: '', kind: 'own', isDefault: true, isLike: true }],
        savedAt: Date.now(),
      })
      musicDb.setKv('swr:playlist-songs:kugou:2', {
        data: { name: '我喜欢', cover: '', trackCount: 0, songs: [] },
        savedAt: Date.now(),
      })

      const handler = createMusicRouter({
        settings,
        providerStore,
        library,
        onlineCache,
        userState,
        playlists,
        control,
        sse,
        musicDb,
      })
      const server = http.createServer((req, res) => {
        void handler(req, res)
      })
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      const port = (server.address() as { port: number }).port
      const base = `http://127.0.0.1:${port}`

      try {
        // 1) Poisoned 0-song cache must be ignored; private own playlist must NOT fall back to public specialid=2
        const res1 = await fetch(`${base}/music/online/playlist-songs?provider=kugou&id=2&kind=own`)
        expect(res1.status).toBe(401)
        const j1 = await res1.json()
        expect(j1.ok).toBe(false)
        expect(j1.error.code).toBe('AUTH_EXPIRED')
        expect(j1.error.action).toBe('relogin')

        // 2) Valid non-empty cache is served normally, and a failed refresh=1 returns 401 without wiping valid cache
        musicDb.setKv('swr:playlist-songs:kugou:2', {
          data: {
            name: '我喜欢',
            cover: '',
            trackCount: 1,
            songs: [{ key: 'online:kugou:abc', path: 'online:kugou:abc', source: 'kugou', providerId: 'abc', title: '晴天', artist: '周杰伦', album: '', durationSec: 200, hasCover: false, likeLevel: 0, plays: 0 }],
          },
          savedAt: Date.now(),
        })
        const resCached = await (await fetch(`${base}/music/online/playlist-songs?provider=kugou&id=2&kind=own`)).json()
        expect(resCached.ok).toBe(true)
        expect(resCached.tracks.length).toBe(1)

        const resForce = await fetch(`${base}/music/online/playlist-songs?provider=kugou&id=2&kind=own&refresh=1`)
        expect(resForce.status).toBe(401)

        // Valid cache still intact after failed force sync
        const afterForce = musicDb.getKv<{ data: { songs: unknown[] } }>('swr:playlist-songs:kugou:2')
        expect(afterForce?.data.songs.length).toBe(1)
      } finally {
        await new Promise<void>((r) => server.close(() => r()))
        musicDb.close()
      }
    })
  })
})
