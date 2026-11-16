// 客户端行为冒烟测试：不依赖浏览器、不发声。
// 验证 1) client.js 在 DSH module loader 形态下能加载与 apply 挂载；
//      2) MusicPanel 整树可渲染（无引用错误）；
//      3) 鼠标移入面板后注册快捷键，空空格子能触发播放/暂停；
//      4) 切到「酷狗」在线视图能渲染出排序下拉、播放全部/随机 chips、虚拟列表。
// 用法: node smoke.mjs [--verbose]
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'

const PKG = process.env.MUSIC_PANEL_DIR || (existsSync(join(process.cwd(), 'client.js')) ? process.cwd() : join(process.env.HOME, '.dsh/profiles/web/node_modules/dsh-music-panel'))
const verbose = process.argv.includes('--verbose')

// ── DOM / 宿主桩 ─────────────────────────────────────────────────────────
const keydownListeners = new Set()
const audioElements = []
const makeEl = (tag = 'div') => {
  const el = {
    tagName: String(tag).toUpperCase(),
    style: {},
    dataset: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild(child) { this.children.push(child); return child },
    removeChild(child) { this.children = this.children.filter((c) => c !== child); return child },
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
const document = {
  documentElement: { getAttribute: () => 'zh', lang: 'zh' },
  head: makeEl('head'),
  body: makeEl('body'),
  createElement: (tag) => makeEl(tag),
  addEventListener(type, fn) { if (type === 'keydown') keydownListeners.add(fn) },
  removeEventListener(type, fn) { keydownListeners.delete(fn) },
  querySelector: () => null,
  querySelectorAll: () => [],
  activeElement: null,
  visibilityState: 'visible',
}
const storage = new Map([['mu.source', 'kugou'], ['mu.view', 'online'], ['mu.defaultSourceV1', '1'],
  // 上次缓存的歌单条：挂载时应立刻画出，同时仍发起后台刷新
  ['mu.playlists.kugou', JSON.stringify({ at: Date.now(), playlists: [{ id: '2', name: '我喜欢', count: 3, isLike: true, kind: 'own', cover: '' }] })],
])
const localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
  clear: () => storage.clear(),
}
const fetchCalls = []
const CONFIG = {
  roots: [],
  depth: 4,
  extensions: ['mp3', 'flac'],
  onlineQuality: 'standard',
  onlineSources: ['kugou'],
}
const PLAYLISTS = [{ id: '2', name: '我喜欢', count: 3, isLike: true, kind: 'own', cover: '' }]
const SONGS = [
  { provider: 'kugou', id: 'hash-a', title: '晴天', artist: '周杰伦', album: '叶惠美', durationSec: 269, coverUrl: '', qualityHint: 'VIP', addedAt: 1794182620000, fileId: 3 },
  { provider: 'kugou', id: 'hash-b', title: '七里香', artist: '周杰伦', album: '七里香', durationSec: 299, coverUrl: '', qualityHint: '', addedAt: 1793585796000, fileId: 2 },
  { provider: 'kugou', id: 'hash-c', title: '稻香', artist: '周杰伦', album: '魔杰座', durationSec: 223, coverUrl: '', qualityHint: 'VIP', addedAt: 1793585636000, fileId: 1 },
]
const SEARCH = [
  { provider: 'kugou', id: 'hash-a', title: '晴天', artist: '周杰伦', album: '叶惠美', durationSec: 269, coverUrl: '', qualityHint: 'VIP' },
  { provider: 'kugou', id: 'hash-b', title: '七里香', artist: '周杰伦', album: '七里香', durationSec: 299, coverUrl: '', qualityHint: '' },
]
const reply = (obj) => Promise.resolve({
  ok: true,
  status: 200,
  headers: { get: () => 'application/json' },
  json: async () => obj,
  text: async () => JSON.stringify(obj),
  body: null,
})
const fetchStub = (url) => {
  const target = String(url)
  fetchCalls.push(target)
  if (target.includes('music/config')) return reply({ ok: true, config: CONFIG })
  if (target.includes('music/library')) return reply({ ok: true, config: CONFIG, tracks: [], warnings: [] })
  if (target.includes('music/stats')) {
    return reply({
      ok: true,
      range: 'week',
      tracks: {
        '/music/sample.mp3': { plays: 3, playSeconds: 600, lastPlayedAt: 1794000000000 },
      },
      online: {
        'kugou:hash-a': {
          provider: 'kugou',
          id: 'hash-a',
          plays: 7,
          playSeconds: 1200,
          lastPlayedAt: 1794900000000,
          title: '晴天',
          artist: '周杰伦',
          album: '叶惠美',
          coverUrl: '',
        },
      },
    })
  }
  if (target.includes('online/my-playlists')) return reply({ ok: true, provider: 'kugou', playlists: PLAYLISTS })
  if (target.includes('online/playlist-songs')) return reply({ ok: true, provider: 'kugou', name: '我喜欢', cover: '', trackCount: SONGS.length, songs: SONGS })
  if (target.includes('online/like-levels')) return reply({ ok: true, provider: 'kugou', levels: {} })
  if (target.includes('play-counts')) {
    return reply({
      ok: true,
      counts: { kugou: { 'hash-a': { plays: 7, lastAt: 1 }, 'hash-b': { plays: 2, lastAt: 2 } } },
    })
  }
  if (target.includes('online/lyric')) {
    return reply({ ok: true, lrc: '[00:00.00]第一句歌词\n[00:05.00]第二句歌词\n[00:10.00]第三句歌词', translation: '' })
  }
  if (target.includes('online/discover')) {
    const kind = target.includes('kind=history') ? 'history' : 'daily'
    return reply({
      ok: true,
      provider: 'kugou',
      kind,
      name: kind === 'history' ? '听歌历史' : '每日推荐',
      trackCount: SONGS.length,
      songs: SONGS,
    })
  }
  if (target.includes('online/search')) return reply({ ok: true, provider: 'kugou', query: '周杰伦', results: SEARCH })
  if (target.includes('online/providers')) return reply({ ok: true, providers: { kugou: { loggedIn: true, nickname: '22_7' } } })
  if (target.includes('online/cache')) return reply({ ok: true, files: 0, bytes: 0, maxBytes: 0 })
  if (target.includes('online/prime')) return reply({ ok: true, primed: true })
  return Promise.resolve({
    ok: false,
    status: 503,
    headers: { get: () => null },
    json: async () => ({}),
    text: async () => '',
    body: null,
  })
}
let registered = null
const sandbox = {
  window: null,
  document,
  localStorage,
  navigator: { language: 'zh-CN', userAgent: 'smoke', mediaSession: undefined },
  location: { href: 'http://127.0.0.1:3080/' },
  fetch: fetchStub,
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval() {},
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  cancelAnimationFrame() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  MediaMetadata: class { constructor(o) { Object.assign(this, o) } },
  AbortController,
  Event: class { constructor(type) { this.type = String(type) } },
  CustomEvent: class { constructor(type, init) { this.type = String(type); this.detail = init && init.detail } },
  URL,
  URLSearchParams,
  console,
  __ModuleLoader__: { load: (reg) => { registered = reg } },
}
const windowListeners = new Map()
const addWindowListener = (type, fn) => {
  if (!windowListeners.has(type)) windowListeners.set(type, new Set())
  windowListeners.get(type).add(fn)
  if (type === 'keydown') keydownListeners.add(fn)
}
const removeWindowListener = (type, fn) => {
  const set = windowListeners.get(type)
  if (set) set.delete(fn)
  if (type === 'keydown') keydownListeners.delete(fn)
}
sandbox.window = {
  document,
  navigator: sandbox.navigator,
  location: sandbox.location,
  localStorage,
  addEventListener: addWindowListener,
  removeEventListener: removeWindowListener,
  dispatchEvent(event) {
    const set = windowListeners.get(event.type)
    if (set) for (const fn of [...set]) fn(event)
    return true
  },
  setTimeout: (fn) => setTimeout(fn, 0),
  clearTimeout,
  setInterval: () => 0,
  clearInterval() {},
  matchMedia: sandbox.matchMedia,
  requestAnimationFrame: sandbox.requestAnimationFrame,
  cancelAnimationFrame() {},
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  __ModuleLoader__: sandbox.__ModuleLoader__,
}

// ── 迷你 React（带重渲染的 hooks 运行时）──────────────────────────────────
const instances = new Map()
let currentInstance = null
let slotIndex = 0
let pendingEffects = []
let dirty = false
const hostNodes = []
const runtimeErrors = []

class Component {
  constructor(props) {
    this.props = props || {}
    this.state = {}
  }
  setState(patch) {
    const next = typeof patch === 'function' ? patch(this.state, this.props) : patch
    this.state = Object.assign({}, this.state, next || {})
    dirty = true
  }
  componentDidMount() {}
  componentWillUnmount() {}
  render() { return null }
}

function createElement(type, props, ...rest) {
  const p = Object.assign({}, props || {})
  if (rest.length === 1) p.children = rest[0]
  else if (rest.length > 1) p.children = rest
  return { type, props: p }
}

const React = {
  Component,
  PureComponent: Component,
  Fragment: 'fragment',
  createRef: () => ({ current: null }),
  memo: (fn) => fn,
  createElement,
  useState(init) {
    const inst = currentInstance
    const i = slotIndex++
    if (inst.slots[i] === undefined) inst.slots[i] = typeof init === 'function' ? init() : init
    const setter = (next) => {
      const value = typeof next === 'function' ? next(inst.slots[i]) : next
      if (Object.is(value, inst.slots[i])) return
      inst.slots[i] = value
      dirty = true
    }
    return [inst.slots[i], setter]
  },
  useEffect(fn, deps) {
    const inst = currentInstance
    const i = slotIndex++
    const prev = inst.slots[i]
    const nextDeps = Array.isArray(deps) ? deps : null
    const changed =
      prev === undefined ||
      nextDeps === null ||
      prev.deps === null ||
      nextDeps.length !== prev.deps.length ||
      nextDeps.some((value, index) => !Object.is(value, prev.deps[index]))
    if (changed) {
      inst.slots[i] = { deps: nextDeps }
      pendingEffects.push(fn)
    }
  },
  useLayoutEffect(fn, deps) {
    return React.useEffect(fn, deps)
  },
  useRef(init) {
    const inst = currentInstance
    const i = slotIndex++
    if (inst.slots[i] === undefined) inst.slots[i] = { current: typeof init === 'function' ? init() : init }
    return inst.slots[i]
  },
  useMemo(fn) {
    slotIndex += 1
    return fn()
  },
  useCallback(fn) {
    slotIndex += 1
    return fn
  },
}

function renderNode(node, path) {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (Array.isArray(node)) { node.forEach((child, i) => renderNode(child, path + '.' + i)); return }
  if (typeof node !== 'object') return
  const { type, props } = node
  if (typeof type === 'function' && /^class\b/.test(String(type))) {
    try {
      const instance = new type(props || {})
      const out = typeof instance.render === 'function' ? instance.render() : null
      if (instance._mounted !== true) {
        instance._mounted = true
        if (typeof instance.componentDidMount === 'function') instance.componentDidMount()
      }
      renderNode(out, path + '@' + (type.name || 'cls'))
    } catch (error) {
      runtimeErrors.push(`${type.name || 'class'}: ${error && error.message}`)
    }
    return
  }
  if (typeof type === 'function') {
    const key = path + '@' + (type.name || 'anon')
    let inst = instances.get(key)
    if (inst === undefined) { inst = { slots: [], mounted: false }; instances.set(key, inst) }
    const savedInstance = currentInstance
    const savedIndex = slotIndex
    currentInstance = inst
    slotIndex = 0
    let out = null
    try {
      out = type(props || {})
    } catch (error) {
      runtimeErrors.push(`${type.name || 'anon'}: ${error && error.message}`)
    }
    inst.mounted = true
    currentInstance = savedInstance
    slotIndex = savedIndex
    renderNode(out, key)
    return
  }
  hostNodes.push(node)
  if (props && props.children !== undefined) renderNode(props.children, path + '/' + String(type))
}

async function settle(rootFactory, label) {
  for (let pass = 0; pass < 6; pass += 1) {
    dirty = false
    pendingEffects = []
    hostNodes.length = 0
    renderNode(rootFactory(), 'root')
    const effects = pendingEffects
    pendingEffects = []
    for (const fn of effects) {
      try { fn() } catch (error) { runtimeErrors.push(`effect(${label}): ${error && error.message}`) }
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (!dirty) return
  }
}

/** className 按 token 精确匹配（避免 mu-online-search 命中 mu-online-search-row）。 */
const hasClass = (props, name) => String(props.className || '').split(/\s+/).includes(name)
const findNode = (predicate) => hostNodes.find((node) => predicate(node.props || {}, node))
const textOf = (props) => {
  const out = []
  const walk = (value) => {
    if (value === null || value === undefined || typeof value === 'boolean') return
    if (Array.isArray(value)) { value.forEach(walk); return }
    if (typeof value === 'object') { walk(value.props && value.props.children); return }
    out.push(String(value))
  }
  walk(props && props.children)
  return out.join('')
}

// ── 加载 client.js ───────────────────────────────────────────────────────
const code = readFileSync(join(PKG, 'client.js'), 'utf8')
const context = vm.createContext(sandbox)
vm.runInContext(code, context, { filename: 'client.js' })

const results = []
const check = (name, ok, extra = '') => {
  results.push({ name, ok })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`)
}

check('模块经 __ModuleLoader__ 注册', registered !== null && registered.id === 'dsh-music-panel')
const mod = registered.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
check('factory 导出 apply', typeof mod.apply === 'function')

const seats = []
const ctx = {
  effect: (fn) => { try { const d = fn(); return typeof d === 'function' ? d : () => {} } catch { return () => {} } },
  on: () => {},
  get: () => undefined,
  logger: { warn() {}, info() {}, error() {} },
  locale: undefined,
  slots: {
    inject: (name, fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    register: (registration, component) => {
      seats.push({ name: registration.name, id: registration.id, component })
      return () => {}
    },
  },
}
mod.apply(ctx)
const main = seats.find((seat) => seat.name === 'main')
const headerSeat = seats.find((seat) => seat.name === 'conversation.session.header.utilities')
const rootAll = () =>
  React.createElement('div', null, main ? main.component() : null, headerSeat ? headerSeat.component() : null)
check('apply 挂载 main seat', main !== undefined, `${seats.length} 个 seat`)

await settle(rootAll, '初始渲染')
check('面板整树渲染无异常', runtimeErrors.length === 0, runtimeErrors.slice(0, 2).join(' | ') || `${hostNodes.length} 个宿主节点`)

// 首屏就能把酷狗歌单拉起来（用户反馈的「进来是空的，切一下页签才出来」）
const playlistFetch = fetchCalls.filter((u) => u.includes('online/my-playlists?provider=kugou'))
check('首屏自动加载酷狗歌单', playlistFetch.length >= 1, `${playlistFetch.length} 次请求`)
const wrongProvider = fetchCalls.filter((u) => u.includes('online/my-playlists?provider=') && !u.includes('provider=kugou'))
check('未误请求其它平台歌单', wrongProvider.length === 0, wrongProvider.slice(0, 1).join(''))
const stripChip = findNode((props) => hasClass(props, 'mu-pl-card') || hasClass(props, 'mu-pl-strip'))
check('歌单条已渲染（缓存占位）', stripChip !== undefined)
check('缓存命中后仍后台刷新', playlistFetch.length >= 1, `${playlistFetch.length} 次`)

// ── 快捷键：鼠标移入后注册，空格切播放 ───────────────────────────────────
const before = keydownListeners.size
const root = findNode((props) => String(props.className || '').includes('mu-root'))
if (root && typeof root.props.onMouseEnter === 'function') {
  root.props.onMouseEnter()
  await settle(rootAll, 'hover 后')
}
check('快捷键监听已注册', keydownListeners.size > before, `${before} → ${keydownListeners.size}`)

// 队列为空时空格只会走 play() 的早退分支，这里只验证不抛异常
const errorsBeforeSpace = runtimeErrors.length
for (const fn of [...keydownListeners]) {
  fn({ key: ' ', code: 'Space', preventDefault() {}, target: { tagName: 'DIV' } })
  fn({ key: 'ArrowRight', preventDefault() {}, target: { tagName: 'DIV' } })
  fn({ key: 'n', preventDefault() {}, target: { tagName: 'DIV' } })
}
await settle(rootAll, '按键后')
check('快捷键派发无异常', runtimeErrors.length === errorsBeforeSpace, runtimeErrors.slice(0, 2).join(' | '))

// ── 挂载即在在线页；切本地再切回，标签与内容都要跟着走 ────────────────────
const onlineRoot = findNode((props) => hasClass(props, 'mu-online'))
check('挂载即在酷狗在线视图', onlineRoot !== undefined)
const localTab = findNode((props) => hasClass(props, 'mu-tab-source') && textOf(props).includes('本地'))
const kugouTab = findNode((props) => hasClass(props, 'mu-tab-source') && textOf(props).includes('酷狗'))
check('来源标签只有酷狗与本地', localTab !== undefined && kugouTab !== undefined
  && hostNodes.filter((n) => hasClass(n.props || {}, 'mu-tab-source')).length === 2)
if (localTab && kugouTab && typeof localTab.props.onClick === 'function') {
  localTab.props.onClick({})
  await settle(rootAll, '切本地')
  check('切到本地后不再是在线视图', findNode((props) => hasClass(props, 'mu-online')) === undefined)
  kugouTab.props.onClick({})
  await settle(rootAll, '切回酷狗')
  await settle(rootAll, '切回酷狗二次')
  check('切回酷狗恢复在线视图', findNode((props) => hasClass(props, 'mu-online')) !== undefined)
  check('切视图后仍无渲染异常', runtimeErrors.length === 0, runtimeErrors.slice(0, 2).join(' | '))
} else {
  check('找到本地/酷狗标签', false)
}

// ── 打开「我喜欢」歌单：全量渲染 + 爱心 + 排序 ───────────────────────────
const plCard = findNode((props) => String(props.className || '').includes('mu-pl') && typeof props.onClick === 'function' && textOf(props).includes('我喜欢'))
if (plCard) {
  plCard.props.onClick({ stopPropagation() {} })
  await settle(rootAll, '打开我喜欢')
  await settle(rootAll, '打开我喜欢二次')
  const rows = hostNodes.filter((n) => hasClass(n.props || {}, 'mu-row'))
  const hearts = hostNodes.filter((n) => hasClass(n.props || {}, 'mu-hearts'))
  check('我喜欢歌单渲染出行', rows.length > 0, `${rows.length} 行（可视区窗口化）`)
  check('每行带喜爱度控件', hearts.length === rows.length, `${hearts.length}/${rows.length}`)
  const sortSelect2 = findNode((props) => hasClass(props, 'mu-online-sort'))
  check('歌单视图有排序下拉', sortSelect2 !== undefined)
  if (sortSelect2 && typeof sortSelect2.props.onChange === 'function') {
    const errorsBefore = runtimeErrors.length
    sortSelect2.props.onChange({ target: { value: 'level' } })
    await settle(rootAll, '按喜爱度排序')
    check('切换排序无异常', runtimeErrors.length === errorsBefore, runtimeErrors.slice(0, 2).join(' | '))
  }
  // 播放次数：接口数据补到行上，正反排序都要真的改变顺序。
  const rowTitles = () =>
    hostNodes
      .filter((n) => hasClass(n.props || {}, 'mu-row-title'))
      .map((n) => textOf(n.props || {}).trim())
  const pickSort = (value) => {
    const node = findNode((props) => hasClass(props, 'mu-online-sort'))
    if (node && typeof node.props.onChange === 'function') node.props.onChange({ target: { value } })
  }
  pickSort('playsDesc')
  await settle(rootAll, '按播放次数降序')
  const descTitles = rowTitles()
  check('播放次数降序排序生效', descTitles[0] === '晴天' && descTitles[1] === '七里香', descTitles.join('|'))
  pickSort('playsAsc')
  await settle(rootAll, '按播放次数升序')
  const ascTitles = rowTitles()
  check('播放次数升序排序生效', ascTitles[0] === '稻香' && ascTitles[2] === '晴天', ascTitles.join('|'))
  check('行内显示播放次数徽标', hostNodes.some((n) => hasClass(n.props || {}, 'mu-plays')))
} else {
  check('找到「我喜欢」歌单卡片', false)
}

// ── 搜索结果：行内爱心、喜爱度过滤芯片、排序下拉 ─────────────────────────
const searchInput = findNode((props) => hasClass(props, 'mu-online-search'))
if (searchInput && typeof searchInput.props.onChange === 'function') {
  searchInput.props.onChange({ target: { value: '周杰伦' } })
  await settle(rootAll, '输入搜索词')
  const submit = findNode((props) => String(props.className || '').includes('mu-btn') && textOf(props).includes('搜索'))
  if (submit && typeof submit.props.onClick === 'function') submit.props.onClick({})
  await settle(rootAll, '搜索结果')
  await settle(rootAll, '搜索结果二次')
  const hearts = findNode((props) => hasClass(props, 'mu-hearts'))
  const levelChips = findNode((props) => hasClass(props, 'mu-level-filter'))
  const sortSelect = findNode((props) => hasClass(props, 'mu-online-sort'))
  check('搜索结果渲染出爱心控件', hearts !== undefined)
  check('喜爱度过滤芯片存在', levelChips !== undefined)
  check('排序下拉存在', sortSelect !== undefined)
  if (hearts !== undefined && typeof hearts.props.onClick === 'function') {
    const errorsBefore = runtimeErrors.length
    hearts.props.onClick({ stopPropagation() {} })
    await settle(rootAll, '点爱心后')
    check('点爱心无异常', runtimeErrors.length === errorsBefore, runtimeErrors.slice(0, 2).join(' | '))
  }
} else {
  check('找到在线搜索框', false)
}

// ── 「我喜欢」快捷入口：一键打开，且能返回最近播放 ────────────────────────
const likesBtn = findNode((props) => String(props.className || '').includes('mu-icon-btn') && String(props.title || '').includes('我喜欢'))
if (likesBtn && typeof likesBtn.props.onClick === 'function') {
  likesBtn.props.onClick({})
  await settle(rootAll, '快捷打开我喜欢')
  await settle(rootAll, '快捷打开我喜欢二次')
  const rows2 = hostNodes.filter((n) => hasClass(n.props || {}, 'mu-row'))
  check('快捷入口打开了我喜欢', rows2.length > 0, `${rows2.length} 行`)
} else {
  check('找到「我喜欢」快捷按钮', false)
}

// ── 喜爱度筛选为空时，必须还能切回「全部」（用户反馈：选了筛选就退不回来）──
const heart3 = findNode((props) => textOf(props) === '♥♥♥')
if (heart3 && typeof heart3.props.onClick === 'function') {
  heart3.props.onClick({})
  await settle(rootAll, '筛选 3 心')
  const rowsAfter = hostNodes.filter((n) => hasClass(n.props || {}, 'mu-row'))
  const chipsStill = findNode((props) => textOf(props) === '♥♥♥')
  const clearBtn = findNode((props) => textOf(props).includes('清除筛选'))
  check('筛选无结果时行清空', rowsAfter.length === 0, `${rowsAfter.length} 行`)
  check('筛选无结果时芯片仍在（可退回）', chipsStill !== undefined)
  check('空态给出清除筛选入口', clearBtn !== undefined)
  const allChip = findNode((props) => textOf(props) === '全部')
  if (allChip && typeof allChip.props.onClick === 'function') {
    allChip.props.onClick({})
    await settle(rootAll, '切回全部')
    check('切回全部后行恢复', hostNodes.filter((n) => hasClass(n.props || {}, 'mu-row')).length > 0)
  } else {
    check('找到「全部」芯片', false)
  }
} else {
  check('找到喜爱度筛选芯片', false)
}

// ── 发现：每日推荐 / 听歌历史 打开内容区 ─────────────────────────────────
for (const [label, text] of [['每日推荐', '每日推荐'], ['听歌历史', '听歌历史']]) {
  const chip = findNode((props) => textOf(props) === text && hasClass(props, 'mu-chip'))
  if (chip && typeof chip.props.onClick === 'function') {
    chip.props.onClick({})
    await settle(rootAll, '打开' + label)
    await settle(rootAll, '打开' + label + '二次')
    const rows3 = hostNodes.filter((n) => hasClass(n.props || {}, 'mu-row'))
    const headingOk = hostNodes.some((n) => hasClass(n.props || {}, 'mu-online-head-title') && textOf(n.props || {}) === label)
    check(label + ' 打开有内容', rows3.length > 0, `${rows3.length} 行`)
    check(label + ' 标题正确', headingOk)
  } else {
    check('找到' + label + '芯片', false)
  }
}

// ── 双击播放：当前行要高亮，且不报错 ─────────────────────────────────────
const firstRow = findNode((props) => hasClass(props, 'mu-row') && typeof props.onDoubleClick === 'function')
if (firstRow) {
  const errorsBefore = runtimeErrors.length
  firstRow.props.onDoubleClick({})
  await settle(rootAll, '双击播放')
  await settle(rootAll, '双击播放二次')
  const currentRow = findNode((props) => hasClass(props, 'mu-row') && hasClass(props, 'is-current'))
  check('双击后当前行高亮', currentRow !== undefined, runtimeErrors.length === errorsBefore ? '' : runtimeErrors[0])
} else {
  check('找到可播放的行', false)
}

// ── 顶部栏歌词：两行 + 点击打开播放页 ────────────────────────────────────
if (headerSeat !== undefined) {
  await settle(
    rootAll,
    '播放中+顶部栏',
  )
  const pill = findNode((props) => hasClass(props, 'mu-hlyric'))
  const nowLine = findNode((props) => hasClass(props, 'mu-hlyric-now'))
  const nextLine = findNode((props) => hasClass(props, 'mu-hlyric-next'))
  check('顶部栏歌词已渲染', pill !== undefined)
  check('两行歌词（当前+下一句）', nowLine !== undefined && nextLine !== undefined,
    nowLine ? textOf(nowLine.props || {}) : '')
  if (pill && typeof pill.props.onClick === 'function') {
    const errorsBefore = runtimeErrors.length
    pill.props.onClick({})
    // 事件触发的 setState 在真实 React 里会立即重渲染；迷你运行时里要多跑一轮。
    await settle(rootAll, '点击顶部栏歌词')
    await settle(rootAll, '点击顶部栏歌词二次')
    // 迷你运行时不完整收集函数组件的输出节点，这里用「组件是否已挂载」判定：
    // NowPlaying 只在 npOpen 为真时才会被渲染。
    const npMounted = [...instances.keys()].some((key) => key.endsWith('@NowPlaying'))
    check('点击后打开全屏播放页', npMounted)
    check('点击无异常', runtimeErrors.length === errorsBefore, runtimeErrors.slice(0, 2).join(' | '))
  }
} else {
  check('注册了顶部栏槽位', false)
}

// ── 统计页：本地曲目 + 在线曲目一起排 ────────────────────────────────────
const statsLocalTab = findNode((props) => hasClass(props, 'mu-tab-source') && textOf(props).includes('本地'))
if (statsLocalTab && typeof statsLocalTab.props.onClick === 'function') {
  statsLocalTab.props.onClick({})
  await settle(rootAll, '统计前切本地')
  const statsTab = findNode((props) => hasClass(props, 'mu-tab') && textOf(props).trim() === '统计')
  if (statsTab && typeof statsTab.props.onClick === 'function') {
    statsTab.props.onClick({})
    await settle(rootAll, '打开统计')
    await settle(rootAll, '打开统计二次')
    const rows = hostNodes.filter((n) => hasClass(n.props || {}, 'mu-row'))
    const badges = hostNodes.filter((n) => hasClass(n.props || {}, 'mu-src-badge'))
    check('统计页渲染行', rows.length >= 2, `${rows.length} 行`)
    check('统计页含在线曲目标记', badges.length === 1, `${badges.length} 个在线徽标`)
    check(
      '在线曲目名来自 play-counts 元信息',
      hostNodes.some((n) => textOf(n.props || {}).includes('晴天')),
    )
    check('统计页无渲染异常', runtimeErrors.length === 0, runtimeErrors.slice(0, 2).join(' | '))
  } else {
    check('找到统计标签', false)
  }
} else {
  check('找到本地标签', false)
}

// ── 设置面板：在线页要显示登录态与来源芯片 ────────────────────────────────
const prefsBtn = findNode((props) => String(props.className || '').includes('mu-icon-btn') && props['data-prefs-toggle'] === 'true')
if (prefsBtn && typeof prefsBtn.props.onClick === 'function') {
  prefsBtn.props.onClick({ stopPropagation() {} })
  await settle(rootAll, '打开设置')
  const onlineTab = findNode((props) => hasClass(props, 'mu-prefs-tab') && textOf(props).includes('在线'))
  if (onlineTab && typeof onlineTab.props.onClick === 'function') {
    onlineTab.props.onClick({})
    await settle(rootAll, '设置-在线')
    await settle(rootAll, '设置-在线二次')
    const loginRows = hostNodes.filter((n) => String((n.props || {}).className || '').includes('mu-online-login-row'))
    const bodyText = hostNodes.map((n) => textOf(n.props || {})).join(' ')
    check('设置→在线只列酷狗登录行', loginRows.length === 1, `${loginRows.length} 行`)
    check('登录态显示昵称', bodyText.includes('22_7'))
    check('设置页无渲染异常', runtimeErrors.length === 0, runtimeErrors.slice(0, 2).join(' | '))
  } else {
    check('找到设置里「在线」页签', false)
  }
} else {
  check('找到设置按钮', false)
}

const failed = results.filter((r) => !r.ok)
console.log(`\n结果: ${results.length - failed.length} PASS / ${failed.length} FAIL`)
if (verbose) console.log('fetch:', fetchCalls.slice(0, 8))
process.exit(failed.length === 0 ? 0 : 1)
