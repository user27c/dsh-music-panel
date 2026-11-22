import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OnlineProvider } from '../../shared/types.ts'
import { createSerialQueue, writeFileAtomic } from './json-store.ts'

export interface KugouSession {
  mid: string
  dfid: string
  guid: string
  token: string
  vipType: string
  vipToken: string
  vipLevel: number
  nickname: string
  userid: number
}

interface ProviderRecordBase {
  cookie: string
  nickname: string
  loggedIn: boolean
}

interface KugouRecord extends ProviderRecordBase {
  mid: string
  dfid: string
  guid: string
  token: string
  vip_type: string
  vip_token: string
  vip_level: string
  userid: number
}

interface ProviderData {
  netease: ProviderRecordBase
  qq: ProviderRecordBase
  kugou: KugouRecord
}

const EMPTY: ProviderData = {
  netease: { cookie: '', nickname: '', loggedIn: false },
  qq: { cookie: '', nickname: '', loggedIn: false },
  kugou: {
    cookie: '',
    mid: '',
    dfid: '',
    guid: '',
    token: '',
    vip_type: '',
    vip_token: '',
    vip_level: '',
    userid: 0,
    nickname: '',
    loggedIn: false,
  },
}

export interface ProviderStore {
  summary: () => Promise<Record<OnlineProvider, { loggedIn: boolean; nickname: string; vipLevel?: number }>>
  cookie: (provider: OnlineProvider) => Promise<string>
  session: (provider: OnlineProvider) => Promise<Partial<KugouSession>>
  setLogin: (provider: OnlineProvider, value: Record<string, unknown>) => Promise<void>
  setSession: (provider: OnlineProvider, value: Record<string, unknown>) => Promise<void>
  clear: (provider?: OnlineProvider) => Promise<void>
}

export function createProviderStore(options: { dir: string }): ProviderStore {
  const file = join(options.dir, 'providers.json')
  const enqueue = createSerialQueue()
  let cache: ProviderData | null = null
  let loading: Promise<ProviderData> | null = null

  async function load(): Promise<ProviderData> {
    if (cache !== null) return cache
    if (loading !== null) return loading
    loading = (async () => {
      try {
        const text = await readFile(file, 'utf8')
        const data = JSON.parse(text) as Partial<ProviderData>
        cache = {
          netease: { ...EMPTY.netease, ...(data.netease ?? {}) },
          qq: { ...EMPTY.qq, ...(data.qq ?? {}) },
          kugou: { ...EMPTY.kugou, ...(data.kugou ?? {}) },
        }
      } catch {
        cache = structuredClone(EMPTY)
      }
      loading = null
      return cache
    })()
    return loading
  }

  async function save(): Promise<void> {
    await writeFileAtomic(file, JSON.stringify(cache, null, 2), { mode: 0o600 })
  }

  return {
    async summary() {
      const data = await load()
      return {
        netease: { loggedIn: data.netease.loggedIn === true, nickname: data.netease.nickname || '' },
        qq: { loggedIn: data.qq.loggedIn === true, nickname: data.qq.nickname || '' },
        kugou: {
          loggedIn: data.kugou.loggedIn === true,
          nickname: data.kugou.nickname || '',
          vipLevel: Number(data.kugou.vip_level) || 0,
        },
      }
    },
    async cookie(provider) {
      const data = await load()
      return data[provider]?.cookie || ''
    },
    async session(provider) {
      const data = await load()
      if (provider !== 'kugou') return {}
      return {
        mid: data.kugou.mid || '',
        dfid: data.kugou.dfid || '',
        guid: data.kugou.guid || '',
        token: data.kugou.token || '',
        vipType: data.kugou.vip_type || '',
        vipToken: data.kugou.vip_token || '',
        vipLevel: Number(data.kugou.vip_level) || 0,
        nickname: data.kugou.nickname || '',
        userid: Number(data.kugou.userid) || 0,
      }
    },
    setLogin(provider, value) {
      return enqueue(async () => {
        const data = await load()
        data[provider] = { ...data[provider], ...value, loggedIn: true } as never
        await save()
      })
    },
    setSession(provider, value) {
      return enqueue(async () => {
        const data = await load()
        if (provider !== 'kugou') return
        data.kugou = {
          ...data.kugou,
          mid: String(value.mid ?? data.kugou.mid ?? ''),
          dfid: String(value.dfid ?? data.kugou.dfid ?? ''),
          guid: String(value.guid ?? data.kugou.guid ?? ''),
          userid: Number(value.userid ?? data.kugou.userid ?? 0) || 0,
        }
        await save()
      })
    },
    clear(provider) {
      return enqueue(async () => {
        const data = await load()
        if (provider === undefined) {
          cache = structuredClone(EMPTY)
        } else {
          data[provider] = structuredClone(EMPTY[provider]) as never
        }
        await save()
      })
    },
  }
}
