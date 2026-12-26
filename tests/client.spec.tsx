// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as JsxRuntime from 'react/jsx-runtime'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ControlCommand, UnifiedTrack } from '../src/shared/types.ts'
import { audioEngine } from '../src/client/engine/audio-engine.ts'
import { sseBridge } from '../src/client/engine/sse-bridge.ts'
import { setHostLocale } from '../src/client/i18n.ts'
import { libraryStore, lyricStore, navStore, prefsStore, viewCache } from '../src/client/store/stores.ts'
import { MusicPanel } from '../src/client/App.tsx'
import { AudioRuntimeHost, HeaderNowPlayingPill } from '../src/client/widgets/ShellWidgets.tsx'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SAMPLE_TRACKS: UnifiedTrack[] = [
  {
    key: 'online:kugou:h1',
    path: 'online:kugou:h1',
    source: 'kugou',
    providerId: 'h1',
    title: '晴天',
    artist: '周杰伦',
    album: '叶惠美',
    durationSec: 269,
    coverUrl: '',
    hasCover: false,
    likeLevel: 3,
    plays: 12,
    addedAt: 1700000000000,
  },
  {
    key: 'local:/music/rain.flac',
    path: '/music/rain.flac',
    source: 'local',
    absPath: '/music/rain.flac',
    folder: 'Chill',
    ext: '.flac',
    title: '夜雨声烦',
    artist: 'Lo-Fi Lab',
    album: 'Focus Sessions',
    durationSec: 195,
    hasCover: false,
    likeLevel: 1,
    plays: 4,
    py: 'yeyushengfan',
    pyf: 'yysf',
    addedAt: 1699999000000,
  },
]

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let ackPayloads: unknown[] = []
let lyricFetchCount = 0

function installMockFetch() {
  ackPayloads = []
  lyricFetchCount = 0

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method || 'GET').toUpperCase()

      if (url.includes('music/config')) {
        return jsonRes({
          ok: true,
          config: {
            roots: ['/music'],
            depth: 4,
            extensions: ['.mp3', '.flac'],
            onlineQuality: 'high',
            onlineSources: ['kugou'],
            smartFallback: false,
          },
        })
      }
      if (url.includes('music/online/providers')) {
        return jsonRes({
          ok: true,
          providers: {
            kugou: { loggedIn: true, nickname: 'TestUser', capabilities: { search: true, wordLyric: true } },
            netease: { loggedIn: false, nickname: '', capabilities: {} },
            qq: { loggedIn: false, nickname: '', capabilities: {} },
          },
          enabled: ['kugou'],
          quality: 'high',
          smartFallback: false,
          cache: { files: 1, bytes: 4096, maxBytes: 1024 * 1024 * 1024 },
        })
      }
      if (url.includes('music/online/my-playlists')) {
        return jsonRes({ ok: true, playlists: [] })
      }
      if (url.includes('music/online/discover')) {
        return jsonRes({ ok: true, tracks: [SAMPLE_TRACKS[0]] })
      }
      if (url.includes('music/online/toplists')) {
        return jsonRes({
          ok: true,
          lists: [{ provider: 'kugou', id: '8888', name: '酷狗TOP500', cover: '', updateFreq: '每日更新' }],
        })
      }
      if (url.includes('music/online/recommended-playlists')) {
        return jsonRes({ ok: true, playlists: [] })
      }
      if (url.includes('music/online/search')) {
        return jsonRes({ ok: true, tracks: [SAMPLE_TRACKS[0]], errors: {} })
      }
      if (url.includes('music/online/lyric') || url.includes('music/lyrics?')) {
        lyricFetchCount += 1
        return jsonRes({
          ok: true,
          trackKey: SAMPLE_TRACKS[0]!.key,
          timed: true,
          wordLevel: true,
          source: 'krc',
          offsetMs: 0,
          lines: [
            {
              t: 0,
              end: 5,
              text: '故事的小黄花',
              words: [
                { t: 0, end: 1.5, text: '故事的' },
                { t: 1.5, end: 3.5, text: '小黄花' },
              ],
              translation: 'The little yellow flower in the story',
            },
            { t: 5, end: 10, text: '从出生那年就飘着' },
          ],
        })
      }
      if (url.includes('music/library')) {
        return jsonRes({ ok: true, tracks: [SAMPLE_TRACKS[1]], roots: ['/music'], truncated: false, scannedAt: Date.now() })
      }
      if (url.includes('music/likes')) {
        return jsonRes({
          ok: true,
          tracks: SAMPLE_TRACKS,
          levels: { 'online:kugou:h1': 3, 'local:/music/rain.flac': 1 },
        })
      }
      if (url.includes('music/playlists')) {
        return jsonRes({ ok: true, playlists: [] })
      }
      if (url.includes('music/history')) {
        return jsonRes({ ok: true, tracks: SAMPLE_TRACKS })
      }
      if (url.includes('music/stats')) {
        return jsonRes({
          ok: true,
          range: 'month',
          totals: { plays: 16, playSeconds: 3200, trackCount: 2 },
          rows: [
            {
              key: 'online:kugou:h1',
              source: 'kugou',
              title: '晴天',
              artist: '周杰伦',
              album: '叶惠美',
              hasCover: false,
              plays: 12,
              playSeconds: 2600,
              lastPlayedAt: Date.now(),
            },
          ],
          daily: [{ day: '2026-11-22', plays: 16, seconds: 3200 }],
          topArtists: [{ artist: '周杰伦', plays: 12, playSeconds: 2600, trackCount: 1 }],
        })
      }
      if (url.includes('music/state')) {
        return jsonRes({ ok: true, state: null })
      }
      if (url.includes('music/control/ack') && method === 'POST') {
        if (typeof init?.body === 'string') ackPayloads.push(JSON.parse(init.body))
        return jsonRes({ ok: true })
      }
      return jsonRes({ ok: true })
    }),
  )
}

describe('Phase 2–4 Client: Sonic Space v2 UI, Shared Lyrics, SSE Control & Bundle Contract', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    setHostLocale('zh', null)
    installMockFetch()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    audioEngine.clearQueue()
    audioEngine.setLeader(true)
    lyricStore.invalidate()
    viewCache.discover.clear()
    viewCache.cloudPlaylist.clear()
    viewCache.toplist.clear()
    viewCache.recentTab.clear()
    viewCache.stats.clear()
    viewCache.recentQuick = null
    navStore.navigate({ view: 'discover' })
    navStore.openNowPlaying(false)
    navStore.toggleQueueDrawer(false)
    prefsStore.update({ headerLyrics: true, wordHighlight: true, showTranslation: true })
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  it('mounts MusicPanel, switches views, preserves Favorites filter bar on empty state & supports unified search', async () => {
    await act(async () => {
      await libraryStore.bootstrap()
      root.render(<MusicPanel />)
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30))
    })

    // Discover view renders TopLists & Daily
    expect(container.textContent).toContain('发现音乐')
    expect(container.textContent).toContain('酷狗TOP500')

    // Switch to Favorites -> filter by "2 心" (0 results) -> filter bar MUST stay visible with Reset button
    const favNav = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('我喜欢'))
    expect(favNav).toBeTruthy()
    await act(async () => {
      favNav!.click()
    })
    expect(container.textContent).toContain('晴天')
    expect(container.textContent).toContain('夜雨声烦')

    const twoHeartChip = [...container.querySelectorAll<HTMLButtonElement>('button.mp-chip')].find(
      (b) => b.textContent?.trim() === '2 心',
    )
    expect(twoHeartChip).toBeTruthy()
    await act(async () => {
      twoHeartChip!.click()
    })
    expect(container.textContent).toContain('当前筛选条件下还没有红心歌曲')
    expect(container.textContent).toContain('重置筛选')
    // Filter chip bar is still present!
    expect([...container.querySelectorAll('button.mp-chip')].some((b) => b.textContent?.trim() === '3 心')).toBe(true)

    const resetBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('重置筛选'))
    await act(async () => {
      resetBtn!.click()
    })
    expect(container.textContent).toContain('晴天')

    // Unified Search (pinyin matches local + online search)
    const searchInput = container.querySelector<HTMLInputElement>('input.mp-search-input')!
    expect(searchInput).toBeTruthy()
    await act(async () => {
      navStore.submitSearch('yysf')
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(container.textContent).toContain('夜雨声烦')

    // Keyboard shortcut isolation: Space inside an input must NOT toggle playback
    const toggleSpy = vi.spyOn(audioEngine, 'toggle')
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }))
    })
    expect(toggleSpy).not.toHaveBeenCalled()

    // Stats & Settings views render cleanly
    const statsNav = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('听歌统计'))
    await act(async () => {
      statsNav!.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(container.textContent).toContain('听歌统计')
    expect(container.textContent).toContain('周杰伦')

    const settingsNav = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('设置'))
    await act(async () => {
      settingsNav!.click()
    })
    expect(container.textContent).toContain('在线音源与账号')
    expect(container.textContent).toContain('在线缓存管理')
  })

  it('executes AI SSE control commands via AudioRuntimeHost even when MusicPanel is unmounted and shares LyricStore with HeaderNowPlayingPill', async () => {
    await act(async () => {
      root.render(
        <>
          <AudioRuntimeHost />
          <HeaderNowPlayingPill />
        </>,
      )
    })

    // Dispatch SSE play_tracks command while MusicPanel is NOT mounted
    const cmd: ControlCommand = {
      cmdId: 'cmd-test-1',
      action: 'play_tracks',
      tracks: [SAMPLE_TRACKS[0]!],
      startIndex: 0,
      at: Date.now(),
    }
    await act(async () => {
      await sseBridge.executeControlCommand(cmd)
      await new Promise((r) => setTimeout(r, 30))
    })

    expect(audioEngine.getState().currentTrack?.key).toBe('online:kugou:h1')
    expect(ackPayloads.length).toBeGreaterThanOrEqual(1)
    expect((ackPayloads[0] as { cmdId: string; ok: boolean }).cmdId).toBe('cmd-test-1')
    expect((ackPayloads[0] as { cmdId: string; ok: boolean }).ok).toBe(true)

    // HeaderNowPlayingPill renders 2-line lyrics from shared lyricStore (fetched only once!)
    expect(container.textContent).toContain('故事的小黄花')
    expect(container.textContent).toContain('从出生那年就飘着')
    expect(lyricFetchCount).toBe(1)

    // Now open MusicPanel + NowPlayingStage -> word-by-word karaoke spans render with ZERO extra lyric fetches
    await act(async () => {
      navStore.openNowPlaying(true)
      root.render(
        <>
          <AudioRuntimeHost />
          <HeaderNowPlayingPill />
          <MusicPanel />
        </>,
      )
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(container.querySelectorAll('.mp-lyric-word').length).toBeGreaterThanOrEqual(2)
    expect(container.textContent).toContain('The little yellow flower in the story')
    expect(lyricFetchCount).toBe(1)
  })

  it('CloudPlaylistView surfaces AUTH_EXPIRED with relogin CTA instead of silent empty state', async () => {
    const baseFetch = globalThis.fetch as unknown as ReturnType<typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>>
    const origImpl = baseFetch.getMockImplementation()
    baseFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('music/online/playlist-songs')) {
        return jsonRes(
          {
            ok: false,
            error: {
              code: 'AUTH_EXPIRED',
              message: '获取歌单歌曲失败：登录态已过期或与设备不匹配（20017），请重新扫码登录',
              action: 'relogin',
            },
          },
          401,
        )
      }
      return origImpl!(input, init)
    })

    await act(async () => {
      await libraryStore.bootstrap()
      navStore.navigate({ view: 'cloud-playlist', provider: 'kugou', id: '2', name: '我喜欢', kind: 'own' })
      root.render(<MusicPanel />)
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40))
    })

    expect(container.textContent).toContain('酷狗 登录已过期')
    expect(container.textContent).toContain('20017')
    expect(container.textContent).toContain('重新扫码登录')
  })

  it('built lib/client.js loads via window.__ModuleLoader__ and registers all 7 DSH shell seats', () => {
    const bundlePath = resolve(process.cwd(), 'lib/client.js')
    const source = readFileSync(bundlePath, 'utf8')

    let loadedId = ''
    let exportsObj: Record<string, unknown> = {}
    ;(window as unknown as Record<string, unknown>).__ModuleLoader__ = {
      load(entry: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> }) {
        loadedId = entry.id
        exportsObj = entry.factory((mod) => {
          if (mod === 'react') return React
          if (mod === 'react-dom') return ReactDOM
          if (mod === 'react/jsx-runtime') return JsxRuntime
          throw new Error(`Unexpected runtime require: ${mod}`)
        })
      },
    }

    // Evaluate built bundle
    new Function(source)()

    expect(loadedId).toBe('dsh-music-panel')
    expect(typeof exportsObj.apply).toBe('function')
    expect(exportsObj.inject).toEqual(['slots', 'locale'])

    const registeredSeats: string[] = []
    const cleanups: Array<() => void> = []
    const fakeCtx = {
      effect(fn: () => void | (() => void)) {
        const dispose = fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      locale: {
        register: () => () => {},
        bind: () => (k: string) => k,
      },
      slots: {
        inject(seat: string, cb: () => void | (() => void)) {
          registeredSeats.push(seat)
          return cb()
        },
        register: () => () => {},
      },
    }

    ;(exportsObj.apply as (ctx: typeof fakeCtx) => void)(fakeCtx)

    expect(registeredSeats).toContain('shell.overlay')
    expect(registeredSeats).toContain('sidebar.panellist')
    expect(registeredSeats).toContain('main')
    expect(registeredSeats).toContain('conversation.session.header.utilities')
    expect(registeredSeats).toContain('conversation.input.dock')
    expect(registeredSeats).toContain('conversation.input.right')
    expect(registeredSeats).toContain('plugins.row.config')
    expect(registeredSeats.length).toBe(8)

    for (const fn of cleanups) fn()
  })
})
