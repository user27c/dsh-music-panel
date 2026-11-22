import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import vm from 'node:vm'
import { registerHooks } from 'node:module'
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSerialQueue, writeFileAtomic } from '../lib/json-store.js'
import { createOnlineCache } from '../lib/online-cache.js'
import { createPlayCounts } from '../lib/play-counts.js'
import { createPlayback, sanitizePlayback } from '../lib/playback.js'
import { createProviderStore } from '../lib/provider-store.js'
import { createSettings } from '../lib/settings.js'
import { invalidateKugouCache, lrcTime, myPlaylists, playlistSongs } from '../lib/providers/index.js'

const STUBBED_PKGS = new Set(['node-id3', 'flac-tagger', 'music-metadata', 'pinyin-pro'])
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (STUBBED_PKGS.has(specifier)) {
        return { url: `stub:${specifier}`, shortCircuit: true }
      }
      throw err
    }
  },
  load(url, context, nextLoad) {
    if (url.startsWith('stub:')) {
      const pkg = url.slice(5)
      let source = 'export default {}\n'
      if (pkg === 'flac-tagger') source = 'export const readFlacTags = async () => ({}); export const writeFlacTags = async () => {};\n'
      if (pkg === 'music-metadata') source = 'export const parseFile = async () => ({ common: {}, format: {} }); export const selectCover = () => null;\n'
      if (pkg === 'pinyin-pro') source = 'export const pinyin = (s) => String(s || "");\n'
      return { format: 'module', source, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const { isPrivateHost } = await import('../lib/tags.js')
const { createRoutes } = await import('../lib/routes.js')

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-music-unit-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('json-store: serialized queue and atomic writes survive 20 concurrent updates', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'state.json')
    const enqueue = createSerialQueue()
    let counter = 0
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        enqueue(async () => {
          counter += 1
          await writeFileAtomic(file, JSON.stringify({ count: counter, last: i }))
        }),
      ),
    )
    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.count, 20)
  })
})

test('play-counts: concurrent bumps serialize cleanly and clamp negative delta', async () => {
  await withTempDir(async (dir) => {
    const counts = createPlayCounts({ dir })
    await Promise.all(
      Array.from({ length: 15 }, () =>
        counts.bump('kugou', 'song-1', {
          delta: 1,
          seconds: 10,
          meta: { title: '晴天', artist: '周杰伦' },
        }),
      ),
    )
    const afterBumps = await counts.bump('kugou', 'song-1', { delta: -999 })
    assert.equal(afterBumps.plays, 0)
    const summary = await counts.summarize('week')
    // Total seconds from 15 bumps = 150s -> still present with clamped 0 plays in week bucket.
    assert.equal(summary['kugou:song-1'].plays, 0)
    assert.equal(summary['kugou:song-1'].playSeconds, 150)
    assert.equal(summary['kugou:song-1'].title, '晴天')
  })
})

test('playback: onlineMeta persists and strips non-queue entries', async () => {
  const sanitized = sanitizePlayback({
    queue: ['online:kugou:h1', '/local/a.mp3'],
    index: 99,
    positionSec: 120.456,
    durationSec: 200,
    loop: 'one',
    order: 'random',
    onlineMeta: {
      'online:kugou:h1': {
        title: '七里香',
        artist: '周杰伦',
        album: '七里香',
        coverUrl: 'https://imge.kugou.com/a.jpg',
        durationSec: 299,
        onlineProvider: 'kugou',
      },
      'online:kugou:stale': { title: '不应保留' },
      '/local/a.mp3': { title: '本地无需存' },
    },
  })
  assert.equal(sanitized.index, 1)
  assert.equal(sanitized.positionSec, 120.5)
  assert.deepEqual(Object.keys(sanitized.onlineMeta), ['online:kugou:h1'])
  assert.equal(sanitized.onlineMeta['online:kugou:h1'].title, '七里香')

  await withTempDir(async (dir) => {
    const store = createPlayback({ dir })
    await store.write({
      queue: ['online:kugou:h1'],
      index: 0,
      positionSec: 42,
      durationSec: 299,
      loop: 'all',
      order: 'list',
      onlineMeta: {
        'online:kugou:h1': { title: '七里香', artist: '周杰伦', durationSec: 299, onlineProvider: 'kugou' },
      },
    })
    const reread = await createPlayback({ dir }).read()
    assert.equal(reread.onlineMeta['online:kugou:h1'].title, '七里香')
  })
})

test('online-cache: quality upgrade, LRU utimes, sink cleanup, and listEntries', async () => {
  await withTempDir(async (dir) => {
    const cache = createOnlineCache({ dir, maxBytes: 5500 })
    // Reject tiny (<1024) buffers.
    assert.equal(await cache.store('kugou', 'track1', Buffer.alloc(512, 1), 'audio/mpeg'), null)

    const buf2k = Buffer.alloc(2048, 2)
    await cache.store('kugou', 'track1', buf2k, 'audio/mpeg', { requestedQuality: 'standard' })
    assert.ok(await cache.lookup('kugou', 'track1', 'standard'))
    assert.equal(await cache.lookup('kugou', 'track1', 'high'), null)

    // Upgrading to flac lossless cleans up old mp3 and satisfies lossless.
    await cache.store('kugou', 'track1', Buffer.alloc(2048, 3), 'audio/flac', {
      requestedQuality: 'lossless',
    })
    const upgraded = await cache.lookup('kugou', 'track1', 'lossless')
    assert.ok(upgraded)
    assert.equal(upgraded.contentType, 'audio/flac')
    await assert.rejects(stat(join(dir, 'cache', 'online', 'kugou', 'track1.mp3')))

    // Second item fits within 5500; age first item, then add 3rd item to trigger LRU prune.
    await cache.store('netease', 'song-a', Buffer.alloc(2048, 4), 'audio/mpeg', {
      requestedQuality: 'high',
    })
    const oldTime = new Date(Date.now() - 60_000)
    await utimes(upgraded.file, oldTime, oldTime)
    await cache.store('qq', 'song-b', Buffer.alloc(2048, 5), 'audio/mpeg', { requestedQuality: 'high' })
    await assert.rejects(stat(upgraded.file))
    assert.ok(await cache.lookup('qq', 'song-b', 'high'))

    const entries = await cache.listEntries()
    assert.ok(entries.length >= 1)

    // Sink abort removes temp file and clears active marker.
    const sink = await cache.createSink('kugou', 'abort-id', 'audio/mpeg', 2048, {
      requestedQuality: 'high',
    })
    sink.write(Buffer.alloc(1500, 9))
    assert.equal(cache.progress('kugou', 'abort-id').bytes, 1500)
    await sink.abort()
    assert.equal(cache.progress('kugou', 'abort-id'), null)

    // Pending .tmp survives clear().
    const tmpPath = join(dir, 'cache', 'online', 'kugou', 'inflight.mp3.1.tmp')
    await mkdir(join(dir, 'cache', 'online', 'kugou'), { recursive: true })
    await writeFile(tmpPath, Buffer.alloc(1200, 7))
    await cache.clear()
    assert.ok((await stat(tmpPath)).isFile())
  })
})

test('providers & tags: lrcTime overflow rounding and isPrivateHost SSRF guard', () => {
  assert.equal(lrcTime(119.9999), '[02:00.000]')
  assert.equal(lrcTime(0), '[00:00.000]')
  assert.equal(lrcTime(61.5), '[01:01.500]')

  for (const host of [
    'localhost',
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.5',
    '192.168.1.1',
    '169.254.169.254',
    '0.0.0.0',
    '[::1]',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    'nas.local',
  ]) {
    assert.equal(isPrivateHost(host), true, `expected ${host} to be blocked`)
  }
  for (const host of ['p1.music.126.net', 'y.gtimg.cn', '8.8.8.8']) {
    assert.equal(isPrivateHost(host), false, `expected ${host} to be allowed`)
  }
})

test('provider-store: persists dfid & guid fields cleanly', async () => {
  await withTempDir(async (dir) => {
    const store = createProviderStore({ dir })
    await store.setSession('kugou', { mid: 'm1', dfid: 'dfid-123', guid: 'guid-456', userid: 42 })
    const reread = await createProviderStore({ dir }).session('kugou')
    assert.equal(reread.mid, 'm1')
    assert.equal(reread.dfid, 'dfid-123')
    assert.equal(reread.guid, 'guid-456')
    assert.equal(reread.userid, 42)
  })
})

test('providers/index: myPlaylists preserves isLike and playlistSongs uses cache without wrong public fallback', async () => {
  const realFetch = globalThis.fetch
  const calls = []
  let failSongFetch = false
  const session = { mid: '1234567890', dfid: 'dfid-ok', guid: 'guid-ok', token: 'tok-ok', userid: 1001 }
  invalidateKugouCache()
  globalThis.fetch = async (url) => {
    const target = String(url)
    calls.push(target)
    if (target.includes('/v7/get_all_list')) {
      return new Response(
        JSON.stringify({
          status: 1,
          data: {
            info: [
              { listid: 999, name: '我喜欢', type: 0, is_def: 2, count: 1 },
            ],
          },
        }),
        { status: 200 },
      )
    }
    if (target.includes('/v4/get_list_all_file')) {
      if (failSongFetch) {
        return new Response(JSON.stringify({ status: 0, errcode: 20017, error_msg: '需要验证' }), { status: 200 })
      }
      return new Response(
        JSON.stringify({
          status: 1,
          data: {
            total: 1,
            info: [
              { hash: 'abc123', name: '周杰伦 - 晴天.mp3', timelen: 269000, fileid: 1, collecttime: 1700000000 },
            ],
          },
        }),
        { status: 200 },
      )
    }
    throw new Error('unexpected endpoint: ' + target)
  }
  try {
    const pls = await myPlaylists('kugou', '', session)
    assert.equal(pls.length, 1)
    assert.equal(pls[0].isLike, true)
    assert.equal(pls[0].isDefault, true)

    const detail = await playlistSongs('kugou', '999', '', session)
    assert.equal(detail.songs.length, 1)
    assert.equal(detail.songs[0].title, '晴天')
    // myPlaylists ran once, playlistSongs reused kgPlaylistsCache instead of calling /v7/get_all_list again.
    assert.equal(calls.filter((u) => u.includes('/v7/get_all_list')).length, 1)

    failSongFetch = true
    await assert.rejects(() => playlistSongs('kugou', '999', '', session), /获取歌单歌曲失败/)
    // Must not fall back to public /pubsongs/v2/get_other_list_file_nofilt on matched cloud playlist failure.
    assert.equal(calls.some((u) => u.includes('get_other_list_file_nofilt')), false)
  } finally {
    globalThis.fetch = realFetch
    invalidateKugouCache()
  }
})

test('routes: /online/stream Range & 416, /online/cover SSRF guard, /config clears library, /play checks stats', async () => {
  await withTempDir(async (dir) => {
    const settings = createSettings({ dir })
    const onlineCache = createOnlineCache({ dir })
    const payload = Buffer.alloc(4096)
    for (let i = 0; i < payload.length; i += 1) payload[i] = i % 256
    await onlineCache.store('kugou', 'cached1', payload, 'audio/mpeg', { requestedQuality: 'high' })

    let clearCalls = 0
    const fakeLibrary = {
      scan: async () => ({ tracks: [], warnings: [] }),
      clear: () => {
        clearCalls += 1
      },
    }

    const baseDeps = {
      settings,
      library: fakeLibrary,
      playlists: { list: async () => [], create: async () => null, update: async () => null, remove: async () => false },
      playback: createPlayback({ dir }),
      favorites: { list: async () => [], toggle: async () => ({ favorite: false, favorites: [] }) },
      onlineCache,
      playCounts: createPlayCounts({ dir }),
    }

    // 1) stats === undefined -> POST /music/play returns 503 instead of TypeError 500
    const handleNoStats = createRoutes(baseDeps)
    const serverNoStats = http.createServer(handleNoStats)
    await new Promise((r) => serverNoStats.listen(0, '127.0.0.1', r))
    const baseNoStats = `http://127.0.0.1:${serverNoStats.address().port}`
    try {
      const playRes = await fetch(`${baseNoStats}/music/play`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: '/tmp/a.mp3' }),
      })
      assert.equal(playRes.status, 503)

      // 2) Range & 416 on cached /music/online/stream
      const r206 = await fetch(`${baseNoStats}/music/online/stream?provider=kugou&id=cached1`, {
        headers: { Range: 'bytes=0-9' },
      })
      assert.equal(r206.status, 206)
      assert.equal(r206.headers.get('content-range'), 'bytes 0-9/4096')
      const chunk = Buffer.from(await r206.arrayBuffer())
      assert.equal(chunk.length, 10)
      assert.deepEqual(chunk, payload.subarray(0, 10))

      const r416 = await fetch(`${baseNoStats}/music/online/stream?provider=kugou&id=cached1`, {
        headers: { Range: 'bytes=99999-' },
      })
      assert.equal(r416.status, 416)
      assert.equal(r416.headers.get('content-range'), 'bytes */4096')

      // 3) Cover SSRF & host allowlist check
      const rCoverBlocked = await fetch(
        `${baseNoStats}/music/online/cover?url=${encodeURIComponent('http://127.0.0.1:8080/secret.jpg')}`,
      )
      assert.equal(rCoverBlocked.status, 400)
      const rCoverForeign = await fetch(
        `${baseNoStats}/music/online/cover?url=${encodeURIComponent('https://example.com/a.jpg')}`,
      )
      assert.equal(rCoverForeign.status, 400)

      // 4) POST /music/config clears library cache
      const rootDir = join(dir, 'music-root')
      await mkdir(rootDir, { recursive: true })
      const rCfg = await fetch(`${baseNoStats}/music/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ roots: [rootDir] }),
      })
      assert.equal(rCfg.status, 200)
      assert.equal(clearCalls, 1)
    } finally {
      await new Promise((r) => serverNoStats.close(r))
    }
  })
})

test('client.js: onlineMeta restore, insertNext, pause cancels pendingAutoplay, and online quality/context UI', async () => {
  const PKG = join(process.cwd())
  const audioElements = []
  const makeEl = (tag = 'div') => {
    const el = {
      tagName: String(tag).toUpperCase(),
      style: {},
      dataset: {},
      children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      appendChild(c) { this.children.push(c); return c },
      removeChild(c) { return c },
      remove() {},
      setAttribute() {},
      getAttribute: () => '',
      addEventListener() {},
      removeEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      getBoundingClientRect: () => ({ top: 0, left: 0, width: 400, height: 600, bottom: 600, right: 400 }),
      focus() {},
      blur() {},
      contains: () => false,
      clientHeight: 600,
      clientWidth: 400,
      scrollTop: 0,
      offsetTop: 0,
      offsetHeight: 0,
    }
    if (String(tag).toLowerCase() === 'audio') {
      el.playCalls = 0
      el.pauseCalls = 0
      el.load = () => {}
      el.play = () => { el.playCalls += 1; return Promise.resolve() }
      el.pause = () => { el.pauseCalls += 1 }
      el.removeAttribute = () => {}
      el.readyState = 0
      el.currentTime = 0
      el.duration = 0
      el.volume = 1
      el.muted = false
      audioElements.push(el)
    }
    return el
  }

  let releaseStreamFetch
  const streamGate = new Promise((resolve) => {
    releaseStreamFetch = resolve
  })
  let releaseStripFetch
  const stripGate = new Promise((resolve) => {
    releaseStripFetch = resolve
  })
  let releaseLikesFetch
  const likesGate = new Promise((resolve) => {
    releaseLikesFetch = resolve
  })

  const storage = new Map([
    ['mu.source', 'kugou'],
    ['mu.view', 'online'],
    ['mu.defaultSourceV1', '1'],
    ['mu.playlists.kugou', JSON.stringify({
      at: Date.now(),
      playlists: [
        { provider: 'kugou', id: 'pl-like', name: '我喜欢', cover: '', trackCount: 1, isDefault: true },
        { provider: 'kugou', id: 'pl-fail', name: '会失败歌单', cover: '', trackCount: 2, isDefault: false },
      ],
    })],
    ['dsh-music.prefs', JSON.stringify({ volume: 0.8, loop: 'all', order: 'list', resumeOnStart: true, autoResume: false })],
  ])

  const savedPlayback = {
    queue: ['online:kugou:saved-id'],
    index: 0,
    positionSec: 45,
    durationSec: 210,
    loop: 'all',
    order: 'list',
    onlineMeta: {
      'online:kugou:saved-id': {
        title: '断点在线歌',
        artist: '周杰伦',
        album: '专辑X',
        coverUrl: 'https://imgessl.kugou.com/cover.jpg',
        durationSec: 210,
        onlineProvider: 'kugou',
      },
    },
  }

  const reply = (obj) =>
    Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => obj,
      text: async () => JSON.stringify(obj),
    })

  const fetchStub = (url) => {
    const target = String(url)
    if (target.includes('music/config')) return reply({ ok: true, config: { roots: [], depth: 4, extensions: ['mp3'], onlineQuality: 'high', onlineSources: ['kugou'] } })
    if (target.includes('music/library')) return reply({ ok: true, config: {}, tracks: [], warnings: [] })
    if (target.includes('music/state')) return reply({ ok: true, state: savedPlayback })
    if (target.includes('music/favorites')) return reply({ ok: true, favorites: [] })
    if (target.includes('music/playlists')) return reply({ ok: true, playlists: [] })
    if (target.includes('music/online/my-playlists')) {
      return stripGate.then(() => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          ok: true,
          provider: 'kugou',
          playlists: [
            { provider: 'kugou', id: 'pl-like', name: '我喜欢', cover: '', trackCount: 1, isDefault: true },
            { provider: 'kugou', id: 'pl-fail', name: '会失败歌单', cover: '', trackCount: 2, isDefault: false },
          ],
        }),
      }))
    }
    if (target.includes('music/online/playlist-songs') && target.includes('id=pl-like')) {
      return likesGate.then(() => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          ok: true,
          provider: 'kugou',
          name: '我喜欢',
          cover: '',
          trackCount: 1,
          songs: [{ provider: 'kugou', id: 'like-1', title: '喜爱歌曲', artist: '周杰伦', album: '专', durationSec: 200, coverUrl: '' }],
        }),
      }))
    }
    if (target.includes('music/online/playlist-songs') && target.includes('id=pl-fail')) {
      return Promise.resolve({
        ok: false,
        status: 502,
        headers: { get: () => 'application/json' },
        json: async () => ({ ok: false, error: { code: 'PLAYLIST_SONGS_FAILED', message: '网关超时' } }),
      })
    }
    if (target.includes('music/online/discover')) {
      return reply({
        ok: true,
        provider: 'kugou',
        kind: 'history',
        name: '最近',
        songs: [{ provider: 'kugou', id: 'ctx-1', title: '右键歌曲', artist: '歌手A', album: '专', durationSec: 180, coverUrl: '' }],
      })
    }
    if (target.includes('music/online/like-levels')) return reply({ ok: true, levels: {} })
    if (target.includes('music/play-counts')) return reply({ ok: true, counts: {} })
    if (target.includes('music/online/providers')) return reply({ ok: true, providers: { kugou: { loggedIn: true, nickname: 'tester' } } })
    if (target.includes('music/online/cache')) return reply({ ok: true, files: 0, bytes: 0, maxBytes: 0 })
    if (target.includes('music/online/stream') && target.includes('pending-1')) {
      return streamGate.then(() => ({
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg' },
        blob: async () => new Blob([new Uint8Array(2048)], { type: 'audio/mpeg' }),
      }))
    }
    if (target.includes('music/online/stream')) {
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg' },
        blob: async () => new Blob([new Uint8Array(2048)], { type: 'audio/mpeg' }),
      })
    }
    return reply({ ok: true })
  }

  const instances = new Map()
  const hostNodes = []
  let currentInst = null
  let slotIndex = 0
  let dirty = false
  let pendingEffects = []
  const seats = []
  let audioEl = null

  const ReactStub = {
    createElement(type, props, ...children) {
      const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return { type, props: Object.assign({}, props || {}, flat !== undefined ? { children: flat } : {}) }
    },
    Component: class { constructor(p) { this.props = p || {} } },
    memo: (c) => c,
    useState(init) {
      const inst = currentInst
      const i = slotIndex++
      if (inst.slots[i] === undefined) inst.slots[i] = typeof init === 'function' ? init() : init
      return [inst.slots[i], (v) => { inst.slots[i] = typeof v === 'function' ? v(inst.slots[i]) : v; dirty = true }]
    },
    useEffect(fn, deps) {
      const inst = currentInst
      const i = slotIndex++
      const prev = inst.slots[i]
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) {
        inst.slots[i] = { deps }
        pendingEffects.push(fn)
      }
    },
    useLayoutEffect(fn, deps) { return ReactStub.useEffect(fn, deps) },
    useRef(init) {
      const inst = currentInst
      const i = slotIndex++
      if (inst.slots[i] === undefined) inst.slots[i] = { current: typeof init === 'function' ? init() : init }
      return inst.slots[i]
    },
    useMemo(fn) { slotIndex++; return fn() },
    useCallback(fn) { slotIndex++; return fn },
  }

  function renderNode(node, path) {
    if (node == null || typeof node === 'boolean') return
    if (Array.isArray(node)) { node.forEach((c, i) => renderNode(c, `${path}.${i}`)); return }
    if (typeof node !== 'object') return
    const { type, props } = node
    if (typeof type === 'function' && /^class\b/.test(String(type))) {
      const inst = new type(props || {})
      renderNode(inst.render(), `${path}@${type.name || 'cls'}`)
      return
    }
    if (typeof type === 'function') {
      const key = `${path}@${type.name || 'fn'}`
      let inst = instances.get(key)
      if (!inst) { inst = { slots: [] }; instances.set(key, inst) }
      currentInst = inst
      slotIndex = 0
      const out = type(props || {})
      renderNode(out, key)
      return
    }
    hostNodes.push(node)
    if (type === 'audio' && props && props.ref && props.ref.current === null) {
      if (audioEl === null) audioEl = makeEl('audio')
      props.ref.current = audioEl
    }
    renderNode(props && props.children, `${path}/${String(type)}`)
  }

  async function flushRender() {
    for (let i = 0; i < 6; i += 1) {
      dirty = false
      hostNodes.length = 0
      pendingEffects = []
      renderNode(
        seats.map((s) => ReactStub.createElement(s.component, { key: s.name })),
        'root',
      )
      for (const fn of pendingEffects) fn()
      await new Promise((r) => setTimeout(r, 15))
      if (!dirty) break
    }
  }

  let registered = null
  const document = {
    documentElement: { getAttribute: () => 'zh', lang: 'zh' },
    head: makeEl('head'),
    body: makeEl('body'),
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    activeElement: null,
    visibilityState: 'visible',
  }
  const window = {
    document,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    location: { href: 'http://127.0.0.1:3080/', origin: 'http://127.0.0.1:3080', protocol: 'http:' },
    addEventListener() {},
    removeEventListener() {},
    navigator: { language: 'zh-CN' },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    Blob,
    BroadcastChannel: class { postMessage() {}; addEventListener() {}; close() {} },
    AudioContext: undefined,
    __ModuleLoader__: { load: (reg) => { registered = reg } },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    console: { log() {}, warn() {}, error() {} },
    innerWidth: 1200,
    innerHeight: 800,
  }

  vm.runInNewContext(readFileSync(join(PKG, 'client.js'), 'utf8'), {
    window,
    document,
    localStorage: window.localStorage,
    navigator: window.navigator,
    location: window.location,
    fetch: fetchStub,
    BroadcastChannel: window.BroadcastChannel,
    Blob,
    URL: window.URL,
    AbortController,
    Headers,
    Response,
    Map,
    Set,
    Promise,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Error,
    RegExp,
    isFinite,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    matchMedia: window.matchMedia,
    console: window.console,
    __ModuleLoader__: window.__ModuleLoader__,
  })

  const mod = registered.factory((name) => (name === 'react' ? ReactStub : null))
  mod.apply({
    effect(fn) { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
    on() {},
    get() { return undefined },
    logger: { warn() {}, info() {}, error() {} },
    slots: {
      inject(name, fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
      register(reg, component) {
        seats.push({ name: reg && reg.name, component })
        return () => {}
      },
    },
  })
  await flushRender()

  const player = window.__dshMusicPlayer
  assert.ok(player)
  // 1) Restored queue includes onlineMeta
  const restored = player.getSnapshot()
  assert.equal(restored.queue.length, 1)
  assert.equal(restored.queue[0].title, '断点在线歌')

  // 2) pause() before async online stream resolves must cancel pendingAutoplay
  player.playList([{ path: 'online:kugou:pending-1', title: '延迟歌', artist: 'A', onlineProvider: 'kugou', durationSec: 120 }], 0)
  player.pause()
  releaseStreamFetch()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(audioElements[0].playCalls, 0)

  // 3) insertNext inserts right after active index
  player.insertNext({ path: 'online:kugou:next-1', title: '插队歌', artist: 'B', onlineProvider: 'kugou', durationSec: 90 })
  const snap = player.getSnapshot()
  assert.equal(snap.queue.length, 2)
  assert.equal(snap.queue[1].path, 'online:kugou:next-1')

  // 4) Check settings -> online quality selector rendered
  const textOf = (props) => {
    const out = []
    const walk = (v) => {
      if (v == null || typeof v === 'boolean') return
      if (Array.isArray(v)) { v.forEach(walk); return }
      if (typeof v === 'object') { walk(v.props && v.props.children); return }
      out.push(String(v))
    }
    walk(props && props.children)
    return out.join('')
  }

  const prefsBtn = hostNodes.find((n) => n.type === 'button' && n.props?.title === '设置')
  assert.ok(prefsBtn)
  prefsBtn.props.onClick()
  await flushRender()
  const onlineTab = hostNodes.find((n) => n.type === 'button' && textOf(n.props) === '在线')
  assert.ok(onlineTab)
  onlineTab.props.onClick()
  await flushRender()
  const qualityChip = hostNodes.find((n) => n.type === 'button' && textOf(n.props) === '无损')
  assert.ok(qualityChip, 'expected lossless quality chip in Settings -> Online tab')

  // Close settings popover before interacting with online view
  prefsBtn.props.onClick()
  await flushRender()

  // 5) Clicking 我喜欢 while my-playlists strip refresh is in flight immediately enters loading,
  //    remains loading when strip finishes first, keeps top-right heart shortcut even without isLike,
  //    and shows error + retry when playlist-songs fails.
  const likesShortcut = hostNodes.find((n) => n.type === 'button' && n.props?.title === '打开「我喜欢」')
  assert.ok(likesShortcut, 'expected likesShortcut heart button even when only isDefault+我喜欢 is present')

  const likeCard = hostNodes.find((n) => n.type === 'button' && String(n.props?.className || '').includes('mu-pl-card') && textOf(n.props).includes('我喜欢'))
  assert.ok(likeCard)
  likeCard.props.onClick()
  await flushRender()

  const activeLikeCard = hostNodes.find((n) => n.type === 'button' && String(n.props?.className || '').includes('mu-pl-card') && textOf(n.props).includes('我喜欢'))
  assert.ok(String(activeLikeCard.props.className).includes('is-on'), 'expected clicked playlist card to highlight immediately')
  assert.ok(hostNodes.some((n) => String(n.props?.className || '').includes('mu-spinner')), 'expected spinner immediately on click')

  // Strip finishes first while likes songs are still loading: spinner must NOT be clobbered!
  releaseStripFetch()
  await flushRender()
  assert.ok(hostNodes.some((n) => String(n.props?.className || '').includes('mu-spinner')), 'strip refresh must not cancel playlist detail loading')

  // Now likes songs resolve cleanly.
  releaseLikesFetch()
  await flushRender()
  assert.ok(hostNodes.some((n) => String(n.props?.className || '').includes('mu-row-title') && textOf(n.props).includes('喜爱歌曲')))

  // Clicking a failing playlist shows error + retry button instead of failing silently.
  const failCard = hostNodes.find((n) => n.type === 'button' && String(n.props?.className || '').includes('mu-pl-card') && textOf(n.props).includes('会失败歌单'))
  assert.ok(failCard)
  failCard.props.onClick()
  await flushRender()
  const errNode = hostNodes.find((n) => String(n.props?.className || '').includes('mu-online-error'))
  assert.ok(errNode && textOf(errNode.props).includes('网关超时'), 'expected playlist failure message in UI')
  const retryBtn = hostNodes.find((n) => n.type === 'button' && textOf(n.props) === '刷新' && String(n.props?.className || '').includes('mu-btn'))
  assert.ok(retryBtn, 'expected retry button on failed playlist')
})
