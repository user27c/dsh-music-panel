/**
 * 在线曲目的播放次数（本地持久化）。
 *
 * 本地文件的次数由 `stats.js` 记（扫描时合进 `track.plays`），在线曲目没有文件
 * 路径，`stats.recordPlay()` 的 `resolveTrack()` 会直接 404，所以单独存一份：
 * 键是 `<provider>:<id>`（酷狗是歌曲 hash），值是 `{ plays, lastAt }`，落盘在
 * `<DSH_HOME>/music/play-counts.json`。
 *
 * 计数由前端在「Last.fm 阈值」达标时上报一次（半曲或 4 分钟，先到为准），
 * 服务端只做累加，不重复判断。
 *
 * @module dsh-music-panel/play-counts
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_PER_PROVIDER = 20_000
const MAX_PLAYS = 10_000_000
const PROVIDERS = new Set(['netease', 'qq', 'kugou'])

function positiveInt(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(MAX_PLAYS, Math.trunc(n)))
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
      const plays = positiveInt(entry && typeof entry === 'object' ? entry.plays : entry)
      if (plays <= 0) continue
      const lastAt = Number(entry && typeof entry === 'object' ? entry.lastAt : 0)
      clean[id] = { plays, lastAt: Number.isFinite(lastAt) && lastAt > 0 ? Math.trunc(lastAt) : 0 }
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

/**
 * @param {{ dir: string }} options `dir` 是 `<DSH_HOME>/music`
 */
export function createPlayCounts({ dir }) {
  const file = join(dir, 'play-counts.json')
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

  async function save() {
    await mkdir(dir, { recursive: true })
    await writeFile(file, `${JSON.stringify(cache, null, 2)}\n`, 'utf8')
  }

  return {
    file,
    /** 全部平台的表：`{ kugou: { id: { plays, lastAt } } }`。 */
    async all() {
      const data = await load()
      const out = {}
      for (const [provider, table] of Object.entries(data)) {
        out[provider] = { ...table }
      }
      return out
    },
    /** 单平台的 `{ id: { plays, lastAt } }`。 */
    async table(provider) {
      const data = await load()
      return { ...(data[provider] || {}) }
    },
    /**
     * 累加一次播放。`delta` 允许为负（用于撤销误记），结果不会低于 0。
     * @returns {Promise<{ plays: number, lastAt: number }>}
     */
    async bump(provider, id, delta = 1) {
      if (!PROVIDERS.has(provider) || typeof id !== 'string' || id === '') {
        return { plays: 0, lastAt: 0 }
      }
      const data = await load()
      const table = data[provider] || (data[provider] = {})
      const step = Math.trunc(Number(delta))
      if (!Number.isFinite(step) || step === 0) {
        const current = table[id] || { plays: 0, lastAt: 0 }
        return { ...current }
      }
      const previous = table[id] || { plays: 0, lastAt: 0 }
      const plays = Math.max(0, Math.min(MAX_PLAYS, previous.plays + step))
      if (plays === 0) delete table[id]
      else table[id] = { plays, lastAt: Date.now() }
      data[provider] = trim(table)
      await save()
      return plays === 0 ? { plays: 0, lastAt: 0 } : { ...table[id] }
    },
    /** 直接把次数设成某个值（导入/纠错用），0 表示删除。 */
    async set(provider, id, plays) {
      if (!PROVIDERS.has(provider) || typeof id !== 'string' || id === '') {
        return { plays: 0, lastAt: 0 }
      }
      const data = await load()
      const table = data[provider] || (data[provider] = {})
      const next = positiveInt(plays)
      if (next === 0) delete table[id]
      else table[id] = { plays: next, lastAt: Date.now() }
      data[provider] = trim(table)
      await save()
      return next === 0 ? { plays: 0, lastAt: 0 } : { ...table[id] }
    },
  }
}
