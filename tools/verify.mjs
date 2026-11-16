#!/usr/bin/env node
// dsh-music-panel 0.11.1 补丁回归验证（只调本地 HTTP + 读文件，不播放音频、不出声）
// 用法: node verify.mjs [baseUrl]
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const BASE = (process.argv[2] || 'http://127.0.0.1:3080').replace(/\/$/, '')
const PKG = process.env.MUSIC_PANEL_DIR || (existsSync(join(process.cwd(), 'client.js')) ? process.cwd() : join(process.env.HOME, '.dsh/profiles/web/node_modules/dsh-music-panel'))
const INJ = join(process.env.HOME, '.local/share/dsh-super-injector/lib/index.js')

let pass = 0
let fail = 0
const ok = (name, extra = '') => { pass += 1; console.log(`  PASS  ${name}${extra ? '  — ' + extra : ''}`) }
const bad = (name, extra = '') => { fail += 1; console.log(`  FAIL  ${name}${extra ? '  — ' + extra : ''}`) }

const read = (p) => readFile(p, 'utf8')
const getJson = async (path) => {
  const res = await fetch(BASE + path)
  const text = await res.text()
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`)
  return JSON.parse(text)
}

console.log('1) 静态：client.js 不再硬拦 VIP + 具备排序')
const client = await read(join(PKG, 'client.js'))
if (client.includes("qualityHint !== 'VIP'")) bad('仍有 qualityHint !== \'VIP\' 门控')
else ok('VIP 门控已移除')
if (client.includes('function sortOnlineList') && client.includes('ONLINE_SORT_OPTIONS')) ok('排序函数与选项表存在')
else bad('缺 sortOnlineList / ONLINE_SORT_OPTIONS')
if (client.includes("'online.sort.addedDesc'")) ok('排序 i18n 键存在')
else bad('缺 online.sort.* i18n 键')

console.log('2) 静态：host 侧分页与音质档位')
const kugou = await read(join(PKG, 'lib/providers/kugou.js'))
if (/for \(const quality of qualities\)/.test(kugou)) ok('v5 取链按 prefer 档位循环')
else bad('v5 取链仍写死 flac 首选')
if (kugou.includes('for (let page = 2; info.length < ceiling')) ok('云歌单翻页已实现')
else bad('云歌单仍只取第一页')
if (kugou.includes('addedAt: addedAtSec > 0 ? addedAtSec * 1000 : 0')) ok('收藏时间 addedAt 透出')
else bad('缺 addedAt')

console.log('3) 运行时：「我喜欢」全量 + 收藏时间')
try {
  const pl = await getJson('/music/online/playlist-songs?provider=kugou&id=2')
  const songs = Array.isArray(pl.songs) ? pl.songs : []
  const withAdded = songs.filter((s) => Number(s.addedAt) > 0).length
  if (songs.length >= 1000) ok('歌曲数', `${songs.length} 首（trackCount=${pl.trackCount}）`)
  else bad('歌曲数偏少，可能仍只取首页', `${songs.length}`)
  if (withAdded === songs.length) ok('全部带 addedAt')
  else bad('addedAt 缺失', `${withAdded}/${songs.length}`)
  const newest = songs.slice().sort((a, b) => b.addedAt - a.addedAt)[0]
  if (newest && newest.addedAt > 0) ok('最新收藏', `${newest.title} @ ${new Date(newest.addedAt).toISOString().slice(0, 10)}`)
} catch (error) {
  bad('接口调用失败', error.message)
}

console.log('4) 运行时：VIP 曲目取链（当前音质设置）')
try {
  const cfg = await getJson('/music/config')
  const quality = cfg.config?.onlineQuality || ''
  const vipHash = 'b3a52a7a958bf0aed0ebfba2e9a818b7' // 周杰伦《晴天》VIP 曲（无版权风险：只取响应头，不播放）
  const res = await fetch(`${BASE}/music/online/stream?provider=kugou&id=${vipHash}`, { headers: { Range: 'bytes=0-1' } })
  const type = res.headers.get('content-type') || ''
  const total = Number((res.headers.get('content-range') || '').split('/')[1] || 0)
  if (res.status === 206 || res.status === 200) ok('VIP 直链可用', `${quality || 'default'} → ${type}, ${(total / 1048576).toFixed(1)}MB`)
  else bad('VIP 直链不可用', `HTTP ${res.status}`)
  if (quality === 'standard' && type.includes('mpeg')) ok('标准音质请求到的是 128k mp3')
  if (quality === 'standard' && type.includes('flac')) bad('标准音质仍拉无损（档位顺序没生效）')
} catch (error) {
  bad('取链失败', error.message)
}

console.log('5) 运行时：登录态与会员档位')
try {
  const p = await getJson('/music/online/providers')
  const kg = p.providers?.kugou || {}
  if (kg.loggedIn === true) ok('酷狗已登录', kg.nickname ? `昵称 ${kg.nickname}` : '昵称未回填')
  else bad('酷狗未登录')
} catch (error) {
  bad('状态接口失败', error.message)
}
try {
  const store = JSON.parse(await read(join(process.env.HOME, '.dsh/music/providers.json')))
  const level = String(store.kugou?.vip_level ?? '')
  if (level !== '') ok('会员档位已入库', `svip_level=${level}`)
  else bad('会员档位未入库（重新登录一次或打开设置页补全）')
} catch (error) {
  bad('读 providers.json 失败', error.message)
}

console.log('6) 运行时：来源过滤与喜爱度分级')
try {
  const cfg = await getJson('/music/config')
  const sources = cfg.config?.onlineSources
  if (Array.isArray(sources) && sources.includes('kugou')) ok('在线来源配置', sources.join(','))
  else bad('在线来源配置缺失')
  if (Array.isArray(sources) && sources.length === 1 && sources[0] === 'kugou') ok('只显示酷狗（本地作次栏）')
} catch (error) {
  bad('读配置失败', error.message)
}
try {
  const before = await getJson('/music/online/like-levels?provider=kugou')
  const res = await fetch(BASE + '/music/online/like-levels', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ provider: 'kugou', id: 'verify-probe', level: 2 }),
  })
  const saved = await res.json()
  const after = await getJson('/music/online/like-levels?provider=kugou')
  if (saved.level === 2 && after.levels['verify-probe'] === 2) ok('喜爱度读写', `2 心已落盘（原 ${Object.keys(before.levels || {}).length} 条）`)
  else bad('喜爱度读写', JSON.stringify(saved))
  await fetch(BASE + '/music/online/like-levels', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ provider: 'kugou', id: 'verify-probe', level: 0 }),
  })
} catch (error) {
  bad('喜爱度接口失败', error.message)
}

console.log('7) 运行时：每日推荐 / 听歌历史')
for (const [kind, expectName, minCount] of [['daily', '每日推荐', 10], ['history', '听歌历史', 10]]) {
  try {
    const res = await getJson(`/music/online/discover?provider=kugou&kind=${kind}`)
    const songs = Array.isArray(res.songs) ? res.songs : []
    if (songs.length >= minCount) ok(`${expectName} 可取`, `${songs.length} 首，首条 ${songs[0].title}`)
    else bad(`${expectName} 条数偏少`, String(songs.length))
    if (res.name === expectName) ok(`${expectName} 名称正确`)
    else bad(`${expectName} 名称异常`, String(res.name))
  } catch (error) {
    bad(`${expectName} 接口失败`, error.message)
  }
}

console.log('8) 运行时：播放次数 + 收听时长 + 统计页合并')
try {
  const post = (body) =>
    fetch(BASE + '/music/play-counts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE },
      body: JSON.stringify(body),
    }).then((res) => res.json())
  const first = await post({ provider: 'kugou', id: 'verify-probe', delta: 1, meta: { title: '探针', artist: '测试' } })
  const second = await post({ provider: 'kugou', id: 'verify-probe', delta: 1 })
  if (first.plays === 1 && second.plays === 2) ok('计数累加', '1 → 2')
  else bad('计数累加异常', `${first.plays} → ${second.plays}`)
  const timeOnly = await post({ provider: 'kugou', id: 'verify-probe', seconds: 12.5 })
  if (timeOnly.plays === 2 && Math.abs(timeOnly.seconds - 12.5) < 0.01) ok('只报秒数不加次数', `plays=2 seconds=${timeOnly.seconds}`)
  else bad('秒数累加异常', JSON.stringify(timeOnly))
  const listed = await getJson('/music/play-counts?provider=kugou')
  const entry = listed.counts?.kugou?.['verify-probe']
  if (entry && entry.plays === 2 && entry.seconds === 12.5 && entry.lastAt > 0) ok('计数读取', `plays=2 seconds=12.5`)
  else bad('计数读取异常', JSON.stringify(entry))
  const stats = await getJson('/music/stats?range=all')
  const online = stats.online?.['kugou:verify-probe']
  if (online && online.plays === 2 && online.title === '探针') ok('统计页合并在线曲目', `${online.title} / ${online.playSeconds}s`)
  else bad('统计页未合并在线曲目', JSON.stringify(online))
  const absolute = await post({ provider: 'kugou', id: 'verify-probe', plays: 5 })
  if (absolute.plays === 5) ok('绝对值写入', '5')
  else bad('绝对值写入异常', String(absolute.plays))
  const cleaned = await post({ provider: 'kugou', id: 'verify-probe', plays: 0 })
  const afterClean = await getJson('/music/play-counts?provider=kugou')
  if (cleaned.plays === 0 && afterClean.counts?.kugou?.['verify-probe'] === undefined) ok('清理探针')
  else bad('清理探针失败', JSON.stringify(cleaned))
  const all = await getJson('/music/play-counts')
  if (all.ok === true && typeof all.counts === 'object') ok('全量读取可用', `${Object.keys(all.counts || {}).length} 个平台`)
  else bad('全量读取异常', JSON.stringify(all))
} catch (error) {
  bad('播放次数接口失败', error.message)
}

console.log('9) 注入器：纯 JS 插件的 client 预检')
if (existsSync(INJ)) {
  const inj = await read(INJ)
  if (inj.includes('declaredClient')) ok('预检按 package.json 声明解析 client 入口')
  else bad('注入器仍写死 lib/client.js（重载会误阻断）')
} else {
  console.log('  SKIP  未找到注入器')
}

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
