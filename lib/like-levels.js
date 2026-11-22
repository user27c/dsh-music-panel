/**
 * 在线歌曲的「喜爱度」（1/2/3 心）本地存储。
 *
 * 酷狗 App 的「我喜欢」支持 1 心=喜欢 / 2 心=比较喜欢 / 3 心=非常喜欢，但这套等级
 * 只存在于 App 自己的私有接口里：`/v4/get_list_all_file` 等已实测接口不返回任何
 * level/degree 字段（换 `show_like_degree`、`extend_fields` 等参数也无变化），
 * 猜出来的 `/v1/like_degree` 一类端点全是 404。因此这里先做**本地分级**：
 * 键是 `provider:id`（酷狗是歌曲 hash），值是 1..3，存
 * `<DSH_HOME>/music/like-levels.json`。等拿到 App 真实接口（抓包）再替换来源即可，
 * 前端只认这份 map。
 *
 * @module dsh-music-panel/like-levels
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createSerialQueue, writeFileAtomic } from './json-store.js'

const MAX_ENTRIES = 20_000
const PROVIDERS = new Set(['netease', 'qq', 'kugou'])

function sanitize(raw) {
  const out = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [provider, table] of Object.entries(raw)) {
    if (!PROVIDERS.has(provider) || table === null || typeof table !== 'object' || Array.isArray(table)) continue
    out[provider] = {}
    for (const [id, level] of Object.entries(table)) {
      const n = Number(level)
      if (typeof id !== 'string' || id === '' || !Number.isFinite(n)) continue
      const clamped = Math.max(0, Math.min(3, Math.trunc(n)))
      if (clamped === 0) continue
      out[provider][id] = clamped
      if (Object.keys(out[provider]).length >= MAX_ENTRIES) break
    }
  }
  return out
}

/**
 * @param {{ dir: string }} options `dir` 是 `<DSH_HOME>/music`
 */
export function createLikeLevels({ dir }) {
  const file = join(dir, 'like-levels.json')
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

  return {
    file,
    /** 某个平台的 { id: level } 表。 */
    async levels(provider) {
      const data = await load()
      return { ...(data[provider] || {}) }
    },
    /** 设等级；level<=0 表示清除。返回该曲目的新等级。 */
    set(provider, id, level) {
      return enqueue(async () => {
        if (!PROVIDERS.has(provider) || typeof id !== 'string' || id === '') return 0
        const data = await load()
        const table = { ...(data[provider] || {}) }
        const n = Math.max(0, Math.min(3, Math.trunc(Number(level) || 0)))
        if (n === 0) delete table[id]
        else table[id] = n
        await save({ ...data, [provider]: table })
        return n
      })
    },
  }
}
