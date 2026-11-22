/**
 * 在线曲目的播放次数与收听时长（本地持久化）。
 *
 * 本地文件的统计由 `stats.js` 记（扫描时合进 `track.plays`）。在线曲目没有文件
 * 路径，`stats.recordPlay()` / `addPlayTime()` 的 `resolveTrack()` 会直接 404，
 * 所以单独存一份：键是 `<provider>:<id>`（酷狗是歌曲 hash），落盘在
 * `<DSH_HOME>/music/play-counts.json`。
 *
 * 条目形状（`days` 与 `stats.js` 一致，统计页的「近一周 / 近一月」才能按天过滤）：
 *
 * ```json
 * { "plays": 12, "seconds": 3400.5, "lastAt": 1763000000000,
 *   "days": { "2026-11-16": { "plays": 1, "seconds": 210.4 } },
 *   "meta": { "title": "晴天", "artist": "周杰伦", "album": "叶惠美", "coverUrl": "…" } }
 * ```
 *
 * 次数由前端在「Last.fm 阈值」达标时上报一次（半曲或 4 分钟，先到为准），时长由
 * 前端每 10 秒 flush 一次「真正在播」的秒数；服务端只累加，不重复判断。
 *
 * @module dsh-music-panel/play-counts
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createSerialQueue, writeFileAtomic } from './json-store.js'

const MAX_PER_PROVIDER = 20_000
const MAX_PLAYS = 10_000_000
const MAX_DAYS = 400
const PROVIDERS = new Set(['netease', 'qq', 'kugou'])

function positiveInt(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(MAX_PLAYS, Math.trunc(n)))
}

function nonNegative(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  // 0.1 秒精度，避免浮点累加长尾。
  return Math.round(n * 10) / 10
}

function dayKey(ts) {
  const date = new Date(ts)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function sanitizeMeta(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')
  const meta = {
    title: text(raw.title, 200),
    artist: text(raw.artist, 200),
    album: text(raw.album, 200),
    coverUrl: text(raw.coverUrl, 500),
  }
  if (meta.title === '' && meta.artist === '' && meta.album === '' && meta.coverUrl === '') return null
  return meta
}

function sanitizeDays(raw) {
  const out = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  const keys = Object.keys(raw).filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key))
  // 只留最近 MAX_DAYS 天，按字典序即日期序。
  keys.sort()
  for (const key of keys.slice(-MAX_DAYS)) {
    const bucket = raw[key]
    if (bucket === null || typeof bucket !== 'object') continue
    const plays = positiveInt(bucket.plays)
    const seconds = nonNegative(bucket.seconds)
    if (plays === 0 && seconds === 0) continue
    out[key] = { plays, seconds }
  }
  return out
}

function sanitizeEntry(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const plays = positiveInt(raw.plays)
  const seconds = nonNegative(raw.seconds)
  if (plays === 0 && seconds === 0) return null
  const lastAt = Number(raw.lastAt)
  return {
    plays,
    seconds,
    lastAt: Number.isFinite(lastAt) && lastAt > 0 ? Math.trunc(lastAt) : 0,
    days: sanitizeDays(raw.days),
    meta: sanitizeMeta(raw.meta),
  }
}

function sanitize(raw) {
  const out = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [provider, table] of Object.entries(raw)) {
    if (!PROVIDERS.has(provider)) continue
    if (table === null || typeof table !== 'object' || Array.isArray(table)) continue
    const clean = {}
    for (const [id, entry] of Object.entries(table)) {
      if (typeof id !== 'string' || id === '') continue
      const parsed = sanitizeEntry(entry)
      if (parsed !== null) clean[id] = parsed
    }
    out[provider] = clean
  }
  return out
}

/** 超出上限时按 lastAt 淘汰最旧的，避免一次 import 撑爆文件。 */
function trim(table) {
  const ids = Object.keys(table)
  if (ids.length <= MAX_PER_PROVIDER) return table
  ids.sort((a, b) => (table[b].lastAt || 0) - (table[a].lastAt || 0))
  const kept = {}
  for (const id of ids.slice(0, MAX_PER_PROVIDER)) kept[id] = table[id]
  return kept
}

function pruneDays(entry) {
  const keys = Object.keys(entry.days)
  if (keys.length <= MAX_DAYS) return
  keys.sort()
  for (const key of keys.slice(0, keys.length - MAX_DAYS)) delete entry.days[key]
}

/**
 * @param {{ dir: string }} options `dir` 是 `<DSH_HOME>/music`
 */
export function createPlayCounts({ dir }) {
  const file = join(dir, 'play-counts.json')
  const enqueue = createSerialQueue()
  let cache

  async function load() {
    if (cache !== undefined) return cache
    let parsed = null
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      parsed = null
    }
    cache = sanitize(parsed)
    return cache
  }

  async function save(nextData = cache) {
    await writeFileAtomic(file, `${JSON.stringify(nextData, null, 2)}\n`)
    cache = nextData
  }

  function bucketOf(entry, now) {
    const key = dayKey(now)
    const existing = entry.days[key]
    entry.days[key] = existing === undefined ? { plays: 0, seconds: 0 } : { ...existing }
    return entry.days[key]
  }

  return {
    file,
    /** 全部平台的表：`{ kugou: { id: { plays, seconds, lastAt, meta } } }`。 */
    async all() {
      const data = await load()
      const out = {}
      for (const [provider, table] of Object.entries(data)) {
        out[provider] = { ...table }
      }
      return out
    },
    /** 单平台的 `{ id: { plays, seconds, lastAt, meta } }`。 */
    async table(provider) {
      const data = await load()
      return { ...(data[provider] || {}) }
    },
    /**
     * 累加：`delta` 是次数（可为 0），`seconds` 是这次真正播放的秒数，
     * `meta` 用来把曲目名存下来（统计页要显示，缓存里查不到时兜底）。
     * @returns {Promise<{ plays: number, seconds: number, lastAt: number }>}
     */
    bump(provider, id, options = {}) {
      return enqueue(async () => {
        const empty = { plays: 0, seconds: 0, lastAt: 0 }
        if (!PROVIDERS.has(provider) || typeof id !== 'string' || id === '') return empty
        const step = Math.trunc(Number(options.delta) || 0)
        const seconds = nonNegative(options.seconds)
        const meta = sanitizeMeta(options.meta)
        const data = await load()
        const table = { ...(data[provider] || {}) }
        const previous = table[id] || { plays: 0, seconds: 0, lastAt: 0, days: {}, meta: null }
        if (step === 0 && seconds === 0 && meta === null) {
          return { plays: previous.plays, seconds: previous.seconds, lastAt: previous.lastAt }
        }
        const now = Date.now()
        const entry = {
          plays: Math.max(0, Math.min(MAX_PLAYS, previous.plays + step)),
          seconds: nonNegative(previous.seconds + seconds),
          lastAt: now,
          days: { ...previous.days },
          meta: previous.meta,
        }
        if (meta !== null) entry.meta = { ...(previous.meta || {}), ...meta }
        const bucket = bucketOf(entry, now)
        bucket.plays = Math.max(0, Math.min(MAX_PLAYS, bucket.plays + step))
        bucket.seconds = nonNegative(bucket.seconds + seconds)
        if (bucket.plays <= 0 && bucket.seconds <= 0) delete entry.days[dayKey(now)]
        pruneDays(entry)
        table[id] = entry
        const nextData = { ...data, [provider]: trim(table) }
        await save(nextData)
        return { plays: entry.plays, seconds: entry.seconds, lastAt: entry.lastAt }
      })
    },
    /** 直接把次数设成某个值（导入/纠错用），0 表示删除。 */
    set(provider, id, plays) {
      return enqueue(async () => {
        if (!PROVIDERS.has(provider) || typeof id !== 'string' || id === '') {
          return { plays: 0, seconds: 0, lastAt: 0 }
        }
        const data = await load()
        const table = { ...(data[provider] || {}) }
        const next = positiveInt(plays)
        if (next === 0) {
          delete table[id]
          await save({ ...data, [provider]: table })
          return { plays: 0, seconds: 0, lastAt: 0 }
        }
        const previous = table[id] || { plays: 0, seconds: 0, lastAt: 0, days: {}, meta: null }
        table[id] = { ...previous, plays: next, lastAt: Date.now() }
        const nextData = { ...data, [provider]: trim(table) }
        await save(nextData)
        return { plays: next, seconds: table[id].seconds, lastAt: table[id].lastAt }
      })
    },
    /**
     * 统计页用：按 `all` / `week`（近 7 天）/ `month`（近 30 天）聚合，
     * 键是 `<provider>:<id>`，值带曲目元信息。
     */
    async summarize(range = 'all') {
      const data = await load()
      const days = range === 'week' ? 7 : range === 'month' ? 30 : 0
      const now = Date.now()
      const since = days > 0 ? dayKey(now - (days - 1) * 86_400_000) : null
      const out = {}
      for (const [provider, table] of Object.entries(data)) {
        for (const [id, entry] of Object.entries(table)) {
          let plays = entry.plays
          let seconds = entry.seconds
          let lastAt = entry.lastAt
          if (since !== null) {
            plays = 0
            seconds = 0
            lastAt = 0
            for (const [day, bucket] of Object.entries(entry.days)) {
              if (day < since) continue
              plays += bucket.plays
              seconds += bucket.seconds
            }
            // 天桶只按天记，取不到精确时刻；用最近一次播放时间近似。
            lastAt = entry.lastAt
          }
          if (plays <= 0 && seconds <= 0) continue
          const meta = entry.meta || {}
          out[`${provider}:${id}`] = {
            provider,
            id,
            plays,
            playSeconds: Math.round(seconds * 10) / 10,
            lastPlayedAt: lastAt,
            title: meta.title || '',
            artist: meta.artist || '',
            album: meta.album || '',
            coverUrl: meta.coverUrl || '',
          }
        }
      }
      return out
    },
  }
}
