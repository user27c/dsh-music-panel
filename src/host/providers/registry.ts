/**
 * Unified online-music provider registry & adapter facade.
 *
 * Wraps the battle-tested per-platform protocol modules (kugou.js, netease.js, qq.js)
 * and unlocks previously dormant capabilities:
 *   - Word-by-word lyrics (`words`, `translation`, `romanization`) from KRC / QRC / YRC
 *   - TopLists / Charts (`getTopLists`, `getTopListSongs`)
 *   - Recommended Playlists (`getRecommendedPlaylists`)
 *   - Cloud Playlist write operations (opt-in)
 */

import * as NC from './netease.js'
import * as QQ from './qq.js'
import * as KG from './kugou.js'
import { makeOnlineKey } from '../../shared/track.ts'
import type {
  LyricLine,
  OnlinePlaylistSummary,
  OnlineProvider,
  OnlineQuality,
  ProviderCapabilities,
  TopListSummary,
  UnifiedTrack,
} from '../../shared/types.ts'
import type { KugouSession } from '../storage/provider-store.ts'

export const PROVIDERS: readonly OnlineProvider[] = ['kugou', 'netease', 'qq']

export const PROVIDER_CAPABILITIES: Record<OnlineProvider, ProviderCapabilities> = {
  kugou: {
    search: true,
    stream: true,
    lyric: true,
    wordLyric: true,
    playlists: true,
    playlistWrite: true,
    dailyRecommend: true,
    listenHistory: true,
    topLists: true,
    recommendedPlaylists: true,
    qrLogin: true,
  },
  netease: {
    search: true,
    stream: true,
    lyric: true,
    wordLyric: true,
    playlists: true,
    playlistWrite: true,
    dailyRecommend: false,
    listenHistory: false,
    topLists: true,
    recommendedPlaylists: true,
    qrLogin: true,
  },
  qq: {
    search: true,
    stream: true,
    lyric: true,
    wordLyric: true,
    playlists: true,
    playlistWrite: true,
    dailyRecommend: false,
    listenHistory: false,
    topLists: true,
    recommendedPlaylists: true,
    qrLogin: true,
    wxLogin: true,
  },
}

const MAX_RAW_SONGS = 8_000
const rawSongs = new Map<string, Record<string, unknown>>()

function rememberSong(key: string, song: Record<string, unknown>): void {
  if (rawSongs.has(key)) rawSongs.delete(key)
  rawSongs.set(key, song)
  while (rawSongs.size > MAX_RAW_SONGS) {
    const oldest = rawSongs.keys().next().value
    if (oldest === undefined) break
    rawSongs.delete(oldest)
  }
}

const QQ_QUALITY: Record<string, string> = {
  Q000: '无损',
  Q001: '无损',
  AI00: '无损',
  F000: '无损',
  O801: 'OGG',
  M800: '320k',
  M500: '128k',
}

function shapeTrack(provider: OnlineProvider, song: Record<string, unknown>): UnifiedTrack {
  const id = String(provider === 'qq' ? song.songmid ?? song.id ?? '' : song.id ?? song.hash ?? '')
  const payType = Number(song.payType) || 0
  const payplay = Number(song.payplay) || 0
  const fee = Number(song.fee) || 0
  const privilege = Number(song.privilege) || 0
  const payObj = song.pay as Record<string, unknown> | undefined
  let qualityHint = ''
  if (provider === 'qq' && (payplay === 1 || (payObj && Number(payObj.payplay) === 1))) qualityHint = 'VIP'
  if (provider === 'kugou' && (payType > 0 || privilege > 0)) qualityHint = 'VIP'
  if (provider === 'netease' && fee === 1) qualityHint = 'VIP'
  const albumMid = String(song.albummid || '').trim()
  const coverUrl =
    String(song.cover || '') ||
    (albumMid !== '' ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg` : '')
  const key = makeOnlineKey(provider, id)
  return {
    key,
    path: key,
    source: provider,
    providerId: id,
    title: String(song.title || ''),
    artist: Array.isArray(song.artists) ? song.artists.join(' / ') : String(song.artist || ''),
    album: String(song.album || ''),
    durationSec: Number(song.interval) || 0,
    coverUrl,
    hasCover: coverUrl !== '',
    quality: { hint: qualityHint },
    likeLevel: 0,
    plays: 0,
    addedAt: Number(song.addedAt) || 0,
    fileId: Number(song.fileId) || 0,
    orderIndex: Number(song.orderIndex) || 0,
  }
}

export function lrcTime(t: number): string {
  const totalMs = Math.round(Math.max(0, Number(t) || 0) * 1000)
  const minutes = Math.floor(totalMs / 60_000)
  const seconds = Math.floor((totalMs % 60_000) / 1000)
  const ms = totalMs % 1000
  return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(ms).padStart(3, '0')}]`
}

function lyricClassOf(text: string): 'latin' | 'cjk' | 'other' {
  const letters = (text.match(/[a-zA-Z]/g) || []).length
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length
  if (letters >= 3 && cjk === 0) return 'latin'
  if (cjk >= 2 && letters === 0) return 'cjk'
  return 'other'
}

export function parseLrcLines(text: string): LyricLine[] {
  const lines: LyricLine[] = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = /^\[(\d{1,2}):(\d{1,2}(?:\.\d+)?)\](.*)$/.exec(raw.trim())
    if (!m) continue
    const t = Number(m[1]) * 60 + Number(m[2])
    if (!Number.isFinite(t)) continue
    const body = (m[3] || '').trim()
    if (body !== '') lines.push({ t, text: body })
  }
  lines.sort((a, b) => a.t - b.t)
  return lines
}

function splitBilingual(text: string): { lrc: string; trans: string } {
  const lines = parseLrcLines(text)
  if (lines.length === 0) return { lrc: text, trans: '' }
  let latinCount = 0
  let cjkCount = 0
  let firstClass: 'latin' | 'cjk' | null = null
  for (const line of lines) {
    const cls = lyricClassOf(line.text)
    if (cls === 'latin') {
      latinCount += 1
      if (!firstClass) firstClass = 'latin'
    } else if (cls === 'cjk') {
      cjkCount += 1
      if (!firstClass) firstClass = 'cjk'
    }
  }
  const mainClass = latinCount > cjkCount ? 'latin' : cjkCount > latinCount ? 'cjk' : firstClass
  if (!mainClass) return { lrc: text, trans: '' }
  const transClass = mainClass === 'latin' ? 'cjk' : 'latin'
  const kept: LyricLine[] = []
  const trans: string[] = []
  let lastKeepT: number | null = null
  let lastTransT: number | null = null
  for (const line of lines) {
    const cls = lyricClassOf(line.text)
    const isTrans = cls === transClass
    const afterKeep = lastKeepT !== null && Math.abs(line.t - lastKeepT) < 0.6
    const sameTrans = lastTransT !== null && line.t === lastTransT
    if (isTrans && (afterKeep || sameTrans)) {
      trans.push(lrcTime(line.t) + line.text)
      lastTransT = line.t
      continue
    }
    kept.push(line)
    lastKeepT = line.t
    lastTransT = null
  }
  if (trans.length === 0) return { lrc: text, trans: '' }
  return {
    lrc: kept.map((l) => lrcTime(l.t) + l.text).join('\n'),
    trans: trans.join('\n'),
  }
}

function mergeTranslationIntoLines(lines: LyricLine[], transText: string): LyricLine[] {
  const transLines = parseLrcLines(transText)
  if (transLines.length === 0) return lines
  return lines.map((line) => {
    let best: LyricLine | null = null
    let bestDiff = 0.65
    for (const tr of transLines) {
      const diff = Math.abs(tr.t - line.t)
      if (diff <= bestDiff) {
        bestDiff = diff
        best = tr
      }
    }
    return best ? { ...line, translation: line.translation || best.text } : line
  })
}

const kugouDevices = new Map<string, Partial<KugouSession>>()
let kugouRegistered = { dfid: '', at: 0 }
const KG_PLAYLIST_CACHE_TTL_MS = 5 * 60 * 1000
const kgPlaylistsCache = new Map<string, { at: number; byId: Map<string, Record<string, unknown>> }>()

export function invalidateKugouCache(): void {
  kgPlaylistsCache.clear()
}

export function createKugouDevice(): Partial<KugouSession> {
  return KG.createDeviceIdentity() as Partial<KugouSession>
}

async function ensureKugouDevice(session: Partial<KugouSession>): Promise<Partial<KugouSession>> {
  const now = Date.now()
  if (session.dfid && session.dfid === kugouRegistered.dfid && now - kugouRegistered.at < 30 * 60 * 1000) {
    return session
  }
  try {
    const reg = (await KG.registerDevice(session)) as { dfid?: string } | null
    if (reg?.dfid) {
      kugouRegistered = { dfid: reg.dfid, at: now }
      return { ...session, dfid: reg.dfid }
    }
  } catch {
    // Keep stored device identity.
  }
  return session
}

function rememberKugouPlaylists(session: Partial<KugouSession>, items: Record<string, unknown>[]): void {
  const uidKey = String(session.userid || 'anon')
  const byId = new Map<string, Record<string, unknown>>()
  for (const item of items || []) {
    if (item && item.id !== undefined && item.id !== '') byId.set(String(item.id), item)
  }
  kgPlaylistsCache.set(uidKey, { at: Date.now(), byId })
}

function shapePlaylist(provider: OnlineProvider, item: Record<string, unknown>): OnlinePlaylistSummary {
  const creatorGid = String(item.creatorGid || '')
  return {
    provider: (item.source as OnlineProvider) || provider,
    id: String(item.id || ''),
    name: String(item.name || ''),
    cover: String(item.cover || ''),
    trackCount: Number(item.trackCount) || 0,
    creator: String(item.creator || ''),
    kind: String(item.kind || 'own'),
    ...(creatorGid ? { creatorGid } : {}),
    isDefault: item.isDefault === true || item.isLike === true,
    isLike: item.isLike === true,
  }
}

export function isAuthExpiredError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '')
  return /(?:20017|20018|未登录|重新扫码|登录态|登录已过期|请先登录|需要登录|缺少有效设备标识|cookie\s*失效|401)/i.test(msg)
}

export async function search(
  provider: OnlineProvider,
  query: string,
  cookie = '',
): Promise<UnifiedTrack[]> {
  const text = String(query ?? '').trim()
  if (!text) return []
  let results: Record<string, unknown>[] = []
  if (provider === 'netease') {
    const res = (await NC.search(text, cookie)) as { results?: Record<string, unknown>[] }
    results = res.results || []
  } else if (provider === 'qq') {
    const res = (await QQ.search(text, cookie)) as { results?: Record<string, unknown>[] }
    results = res.results || []
  } else if (provider === 'kugou') {
    const res = (await KG.search(text, cookie)) as { results?: Record<string, unknown>[] }
    results = res.results || []
  }
  return results.map((song) => {
    const shaped = shapeTrack(provider, song)
    rememberSong(`${provider}:${shaped.providerId}`, song)
    return shaped
  })
}

export async function resolveStream(
  provider: OnlineProvider,
  id: string,
  cookie = '',
  session: Partial<KugouSession> = {},
  quality: OnlineQuality = 'high',
): Promise<{ url: string; quality: string; dfid?: string }> {
  if (provider === 'netease') {
    const dl = (await NC.getDownloadURL(id, cookie, quality)) as { url?: string; quality?: string }
    return { url: dl.url || '', quality: dl.quality || '' }
  }
  if (provider === 'qq') {
    const dl = (await QQ.getDownloadURL(id, cookie, quality)) as { url?: string; filename?: string }
    const prefix = String(dl.filename || '').slice(0, 4)
    return { url: dl.url || '', quality: QQ_QUALITY[prefix] || '' }
  }
  const song = rawSongs.get(`kugou:${id}`) || { hash: id }
  const ready = await ensureKugouDevice(session || {})
  const prefer =
    quality === 'standard'
      ? ['128', '320']
      : quality === 'high'
        ? ['320', '128']
        : ['flac', 'high', '320', '128']
  const dl = (await KG.getDownloadURL(song, ready, prefer)) as { url?: string; quality?: string }
  return {
    url: dl.url || '',
    quality: dl.quality || '',
    ...(ready.dfid && ready.dfid !== session.dfid ? { dfid: ready.dfid } : {}),
  }
}

export interface OnlineLyricResult {
  lrc: string
  translation: string
  lines: LyricLine[]
  wordLevel: boolean
  source: 'krc' | 'qrc' | 'yrc' | 'lrc' | null
}

/** Fetch online lyrics including word-by-word timestamps (`words`), translations & romanization. */
export async function lyric(
  provider: OnlineProvider,
  id: string,
  cookie = '',
): Promise<OnlineLyricResult> {
  const empty: OnlineLyricResult = { lrc: '', translation: '', lines: [], wordLevel: false, source: null }
  try {
    if (provider === 'kugou') {
      let baseLrc = ''
      try {
        const res = (await KG.getLyric({ hash: id })) as { lyric?: string }
        baseLrc = res.lyric || ''
      } catch {
        baseLrc = ''
      }
      try {
        const word = (await KG.getWordLines({ hash: id })) as {
          lines?: Array<{ t: number; end?: number; text: string; words?: Array<{ t: number; end: number; text: string }> }>
          translations?: string[]
          romanizations?: string[]
          wordLevel?: boolean
        } | null
        if (word && Array.isArray(word.lines) && word.lines.length > 0) {
          const lines: LyricLine[] = word.lines.map((line, i) => ({
            t: Number(line.t) || 0,
            ...(line.end !== undefined ? { end: Number(line.end) } : {}),
            text: String(line.text || ''),
            ...(Array.isArray(line.words) && line.words.length > 0 ? { words: line.words } : {}),
            ...(typeof word.translations?.[i] === 'string' && word.translations[i].trim() !== ''
              ? { translation: word.translations[i].trim() }
              : {}),
            ...(typeof word.romanizations?.[i] === 'string' && word.romanizations[i].trim() !== ''
              ? { romanization: word.romanizations[i].trim() }
              : {}),
          }))
          const lrc =
            baseLrc ||
            lines.map((l) => lrcTime(l.t) + l.text).join('\n')
          const translation = lines
            .filter((l) => l.translation)
            .map((l) => lrcTime(l.t) + l.translation)
            .join('\n')
          return {
            lrc,
            translation,
            lines,
            wordLevel: Boolean(word.wordLevel || lines.some((l) => Array.isArray(l.words) && l.words.length > 0)),
            source: 'krc',
          }
        }
      } catch {
        // Fall back to plain LRC.
      }
      if (!baseLrc) return empty
      const split = splitBilingual(baseLrc)
      const lines = mergeTranslationIntoLines(parseLrcLines(split.lrc), split.trans)
      return { lrc: split.lrc, translation: split.trans, lines, wordLevel: false, source: 'lrc' }
    }

    if (provider === 'qq') {
      const res = (await QQ.getLyric(id, cookie)) as { lyric?: string; trans?: string }
      const base = res.lyric || ''
      try {
        const info = (await QQ.getSongInfoByMid(id, cookie)) as Record<string, unknown>
        const qrc = (await QQ.getQrcLyric(
          {
            songid: Number(info.songid) || 0,
            interval: Number(info.interval) || 0,
            title: String(info.title || ''),
            artist: String(info.artist || ''),
            album: String(info.album || ''),
          },
          cookie,
        )) as {
          lines?: LyricLine[]
          wordLevel?: boolean
          translation?: string
        } | null
        if (qrc && Array.isArray(qrc.lines) && qrc.lines.length > 0) {
          const trans = (qrc.translation || res.trans || '').trim()
          const lines = trans ? mergeTranslationIntoLines(qrc.lines, trans) : qrc.lines
          const lrc = base || lines.map((l) => lrcTime(l.t) + l.text).join('\n')
          return {
            lrc,
            translation: trans,
            lines,
            wordLevel: Boolean(qrc.wordLevel || lines.some((l) => Array.isArray(l.words) && l.words.length > 0)),
            source: 'qrc',
          }
        }
      } catch {
        // Fall back to plain LRC.
      }
      if (!base) return empty
      if (res.trans?.trim()) {
        return {
          lrc: base,
          translation: res.trans,
          lines: mergeTranslationIntoLines(parseLrcLines(base), res.trans),
          wordLevel: false,
          source: 'lrc',
        }
      }
      const split = splitBilingual(base)
      return {
        lrc: split.lrc,
        translation: split.trans,
        lines: mergeTranslationIntoLines(parseLrcLines(split.lrc), split.trans),
        wordLevel: false,
        source: 'lrc',
      }
    }

    // NetEase
    const res = (await NC.getLyric(id, cookie)) as {
      lyric?: string
      trans?: string
      wordLines?: LyricLine[]
      wordLevel?: boolean
    }
    const base = res.lyric || ''
    const trans = res.trans || ''
    if (Array.isArray(res.wordLines) && res.wordLines.length > 0) {
      const lines = trans ? mergeTranslationIntoLines(res.wordLines, trans) : res.wordLines
      return {
        lrc: base || lines.map((l) => lrcTime(l.t) + l.text).join('\n'),
        translation: trans,
        lines,
        wordLevel: Boolean(res.wordLevel || lines.some((l) => Array.isArray(l.words) && l.words.length > 0)),
        source: 'yrc',
      }
    }
    if (!base) return empty
    return {
      lrc: base,
      translation: trans,
      lines: mergeTranslationIntoLines(parseLrcLines(base), trans),
      wordLevel: false,
      source: 'lrc',
    }
  } catch {
    return empty
  }
}

export async function discover(
  provider: OnlineProvider,
  kind: 'daily' | 'history',
  session: Partial<KugouSession> = {},
): Promise<{ name: string; songs: UnifiedTrack[] }> {
  if (provider !== 'kugou') throw new Error('该来源暂不支持每日推荐 / 听歌历史')
  const name = kind === 'daily' ? '每日推荐' : '听歌历史'
  const raw =
    kind === 'daily'
      ? ((await KG.getDailyRecommend(session)) as Record<string, unknown>[])
      : ((await KG.getListenHistory(session)) as Record<string, unknown>[])
  const songs = (raw || []).map((song) => {
    const shaped = shapeTrack(provider, song)
    rememberSong(`${provider}:${shaped.providerId}`, song)
    return shaped
  })
  return { name, songs }
}

export async function topLists(
  provider: OnlineProvider,
  cookie = '',
  session: Partial<KugouSession> = {},
): Promise<TopListSummary[]> {
  let groups: Array<{ toplists?: Record<string, unknown>[] } | Record<string, unknown>> = []
  if (provider === 'kugou') groups = (await KG.getTopLists(session)) as unknown as typeof groups
  else if (provider === 'netease') groups = (await NC.getTopLists(cookie)) as unknown as typeof groups
  else if (provider === 'qq') groups = (await QQ.getTopLists(cookie)) as unknown as typeof groups
  const flat: Record<string, unknown>[] = []
  for (const g of groups || []) {
    if (g && typeof g === 'object' && 'toplists' in g && Array.isArray(g.toplists)) {
      flat.push(...g.toplists)
    } else if (g && typeof g === 'object') {
      flat.push(g as Record<string, unknown>)
    }
  }
  return flat
    .map((item) => ({
      provider,
      id: String(item.id ?? item.rankid ?? item.topId ?? ''),
      name: String(item.name ?? item.rankname ?? item.title ?? ''),
      cover: String(item.cover ?? item.imgurl ?? item.picUrl ?? ''),
      updateFreq: String(item.updateFreq ?? item.updateTime ?? item.updateFrequency ?? ''),
      description: String(item.description ?? item.intro ?? ''),
    }))
    .filter((x) => x.id !== '' && x.name !== '')
}

export async function topListSongs(
  provider: OnlineProvider,
  id: string,
  cookie = '',
  session: Partial<KugouSession> = {},
): Promise<{ name: string; cover: string; songs: UnifiedTrack[] }> {
  let raw: { name?: string; cover?: string; songs?: Record<string, unknown>[] } | Record<string, unknown>[]
  if (provider === 'kugou') raw = (await KG.getTopListSongs(id, session)) as unknown as typeof raw
  else if (provider === 'netease') raw = (await NC.getTopListSongs(id, cookie)) as unknown as typeof raw
  else raw = (await QQ.getTopListSongs(id, cookie)) as unknown as typeof raw

  const list = Array.isArray(raw) ? raw : raw?.songs || []
  const songs = list.map((song) => {
    const shaped = shapeTrack(provider, song)
    rememberSong(`${provider}:${shaped.providerId}`, song)
    return shaped
  })
  return {
    name: Array.isArray(raw) ? '' : String(raw?.name || ''),
    cover: Array.isArray(raw) ? '' : String(raw?.cover || ''),
    songs,
  }
}

export async function recommendedPlaylists(
  provider: OnlineProvider,
  cookie = '',
  session: Partial<KugouSession> = {},
): Promise<OnlinePlaylistSummary[]> {
  let raw: Record<string, unknown>[] = []
  if (provider === 'kugou') {
    const res = (await KG.getRecommendedPlaylists(session)) as unknown as { playlists?: Record<string, unknown>[] }
    raw = Array.isArray(res) ? res : res?.playlists || []
  } else if (provider === 'netease') {
    const res = (await NC.getRecommendedPlaylists(cookie)) as unknown as
      | Record<string, unknown>[]
      | { playlists?: Record<string, unknown>[] }
    raw = Array.isArray(res) ? res : res?.playlists || []
  } else if (provider === 'qq') {
    const res = (await QQ.getRecommendedPlaylists(cookie)) as unknown as
      | Record<string, unknown>[]
      | { playlists?: Record<string, unknown>[] }
    raw = Array.isArray(res) ? res : res?.playlists || []
  }
  return raw.map((item) => shapePlaylist(provider, item)).filter((p) => p.id !== '')
}

export async function kugouProfile(session: Partial<KugouSession> = {}): Promise<{ nickname: string; vipLevel: number }> {
  const me = (await KG.getMyUserInfo(session)) as { nickname?: string; svipLevel?: number }
  return { nickname: String(me.nickname || ''), vipLevel: Number(me.svipLevel) || 0 }
}

export async function loginStart(
  provider: OnlineProvider,
  session: Partial<KugouSession> = {},
  mode = 'qq',
): Promise<{ key: string; imageDataUrl: string; url: string }> {
  if (provider === 'netease') {
    const qr = (await NC.createQRLogin()) as { key: string; imageDataUrl?: string; url?: string }
    return { key: qr.key, imageDataUrl: qr.imageDataUrl || '', url: qr.url || '' }
  }
  if (provider === 'qq') {
    const qr = (mode === 'wx' ? await QQ.createWXQRLogin() : await QQ.createQRLogin()) as {
      key: string
      imageDataUrl?: string
    }
    return { key: qr.key, imageDataUrl: qr.imageDataUrl || '', url: '' }
  }
  let device = session.mid ? session : createKugouDevice()
  try {
    const reg = (await KG.registerDevice(device)) as { dfid?: string } | null
    if (reg?.dfid) device = { ...device, dfid: reg.dfid }
  } catch {
    // Keep generated identity.
  }
  const qr = (await KG.createQRLogin(device)) as { key: string; imageDataUrl?: string; url?: string }
  kugouDevices.set('kugou', device)
  return { key: qr.key, imageDataUrl: qr.imageDataUrl || '', url: qr.url || '' }
}

export async function loginStatus(
  provider: OnlineProvider,
  key: string,
  mode = 'qq',
): Promise<{
  status: string
  cookie: string
  token?: string
  userid?: string
  vipType?: string
  vipToken?: string
  nickname?: string
  vipLevel?: number
  device?: { mid: string; dfid: string; guid: string }
}> {
  if (provider === 'netease') {
    const r = (await NC.checkQRLogin(key)) as { status: string; cookie?: string }
    return { status: r.status, cookie: r.status === 'success' ? r.cookie || '' : '' }
  }
  if (provider === 'qq') {
    const r = (mode === 'wx' ? await QQ.checkWXQRLogin(key) : await QQ.checkQRLogin(key)) as {
      status: string
      cookie?: string
    }
    return { status: r.status, cookie: r.status === 'success' ? r.cookie || '' : '' }
  }
  const device = kugouDevices.get('kugou') || createKugouDevice()
  const r = (await KG.checkQRLogin(key, device)) as {
    status: string
    tokenInfo?: { token?: string; userid?: string | number; vip_type?: string; vip_token?: string }
  }
  const out = {
    status: r.status,
    cookie: '',
    token: r.tokenInfo ? String(r.tokenInfo.token || '') : '',
    userid: r.tokenInfo ? String(r.tokenInfo.userid || '') : '',
    vipType: r.tokenInfo ? String(r.tokenInfo.vip_type || '') : '',
    vipToken: r.tokenInfo ? String(r.tokenInfo.vip_token || '') : '',
    nickname: '',
    vipLevel: 0,
    device: { mid: device.mid || '', dfid: device.dfid || '', guid: device.guid || '' },
  }
  if (r.status === 'success' && out.token !== '') {
    try {
      const me = (await KG.getMyUserInfo({ ...device, token: out.token, userid: out.userid })) as {
        nickname?: string
        svipLevel?: number
      }
      out.nickname = String(me.nickname || '')
      out.vipLevel = Number(me.svipLevel) || 0
    } catch {
      // Keep bare login.
    }
  }
  return out
}

export async function myPlaylists(
  provider: OnlineProvider,
  cookie = '',
  session: Partial<KugouSession> = {},
): Promise<OnlinePlaylistSummary[]> {
  if (provider === 'netease') {
    return ((await NC.getMyPlaylists(cookie)) as Record<string, unknown>[]).map((i) => shapePlaylist('netease', i))
  }
  if (provider === 'qq') {
    return ((await QQ.getMyPlaylists(cookie)) as Record<string, unknown>[]).map((i) => shapePlaylist('qq', i))
  }
  const items = (await KG.getMyPlaylists(session)) as Record<string, unknown>[]
  rememberKugouPlaylists(session, items)
  return items.map((i) => shapePlaylist('kugou', i))
}

export async function playlistSongs(
  provider: OnlineProvider,
  id: string,
  cookie = '',
  session: Partial<KugouSession> = {},
  options?: { kind?: string; cachedPlaylists?: OnlinePlaylistSummary[] },
): Promise<{ name: string; cover: string; trackCount: number; songs: UnifiedTrack[] }> {
  let result: { name?: string; cover?: string; trackCount?: number; songs?: Record<string, unknown>[] }
  if (provider === 'netease') {
    result = (await NC.getPlaylistSongs(id, cookie)) as typeof result
  } else if (provider === 'qq') {
    result = (await QQ.getPlaylistSongs(id, cookie)) as typeof result
  } else {
    let songs: Record<string, unknown>[] = []
    let meta = { name: '', cover: '', trackCount: 0 }
    const requestedKind = String(options?.kind || '').trim()
    const uidKey = String(session?.userid || 'anon')
    const memCached = kgPlaylistsCache.get(uidKey)
    const memHit =
      memCached && Date.now() - memCached.at < KG_PLAYLIST_CACHE_TTL_MS
        ? (memCached.byId.get(String(id)) ?? null)
        : null
    const swrHit = (options?.cachedPlaylists || []).find((entry) => String(entry.id) === String(id)) ?? null
    let matchedItem: Record<string, unknown> | null =
      memHit ?? (swrHit ? (swrHit as unknown as Record<string, unknown>) : null)

    const effectiveKind = requestedKind || String(matchedItem?.kind || '')

    if (effectiveKind === 'own') {
      if (matchedItem) {
        meta = {
          name: String(matchedItem.name || ''),
          cover: String(matchedItem.cover || ''),
          trackCount: Number(matchedItem.trackCount) || 0,
        }
      }
      songs = (await KG.getMyPlaylistSongs(id, session)) as Record<string, unknown>[]
    } else if (effectiveKind === 'collect') {
      let creatorGid = String(matchedItem?.creatorGid || '')
      if (!creatorGid) {
        const mine = (await KG.getMyPlaylists(session, 1, 60, { skipCovers: true })) as Record<string, unknown>[]
        rememberKugouPlaylists(session, mine)
        matchedItem = mine.find((entry) => String(entry.id) === String(id)) ?? matchedItem
        creatorGid = String(matchedItem?.creatorGid || '')
      }
      if (matchedItem) {
        meta = {
          name: String(matchedItem.name || ''),
          cover: String(matchedItem.cover || ''),
          trackCount: Number(matchedItem.trackCount) || 0,
        }
      }
      if (creatorGid) {
        songs = (await KG.getCollectedPlaylistSongs(creatorGid, session)) as Record<string, unknown>[]
      } else {
        songs = (await KG.getMyPlaylistSongs(id, session)) as Record<string, unknown>[]
      }
    } else if (effectiveKind === 'public') {
      const detail = (await KG.getPlaylistSongs(id, session)) as typeof result
      songs = detail.songs || []
      meta = {
        name: String(detail.name || ''),
        cover: String(detail.cover || ''),
        trackCount: Number(detail.trackCount) || 0,
      }
    } else {
      if (!matchedItem && session?.token) {
        try {
          const mine = (await KG.getMyPlaylists(session, 1, 60, { skipCovers: true })) as Record<string, unknown>[]
          rememberKugouPlaylists(session, mine)
          matchedItem = mine.find((entry) => String(entry.id) === String(id)) ?? null
        } catch (err) {
          const numId = Number(id)
          if (isAuthExpiredError(err) && Number.isInteger(numId) && numId > 0 && numId < 100_000) {
            throw err
          }
          matchedItem = null
        }
      }
      if (matchedItem) {
        meta = {
          name: String(matchedItem.name || ''),
          cover: String(matchedItem.cover || ''),
          trackCount: Number(matchedItem.trackCount) || 0,
        }
        if (matchedItem.kind === 'collect' && matchedItem.creatorGid) {
          songs = (await KG.getCollectedPlaylistSongs(matchedItem.creatorGid, session)) as Record<string, unknown>[]
        } else {
          songs = (await KG.getMyPlaylistSongs(id, session)) as Record<string, unknown>[]
        }
      } else {
        const detail = (await KG.getPlaylistSongs(id, session)) as typeof result
        songs = detail.songs || []
        meta = {
          name: String(detail.name || ''),
          cover: String(detail.cover || ''),
          trackCount: Number(detail.trackCount) || 0,
        }
      }
    }
    result = { name: meta.name, cover: meta.cover, trackCount: meta.trackCount || songs.length, songs }
  }
  const songs = (result.songs || []).map((song) => {
    const shaped = shapeTrack(provider, song)
    rememberSong(`${provider}:${shaped.providerId}`, song)
    return shaped
  })
  return {
    name: result.name || '',
    cover: result.cover || '',
    trackCount: Number(result.trackCount) || songs.length,
    songs,
  }
}

export async function addTrackToCloudPlaylist(
  provider: OnlineProvider,
  playlistId: string,
  trackId: string,
  trackName: string,
  cookie = '',
  session: Partial<KugouSession> = {},
): Promise<boolean> {
  if (provider === 'kugou') {
    const raw = rawSongs.get(`kugou:${trackId}`) || { hash: trackId, title: trackName }
    await KG.addSongToPlaylist(raw, playlistId, session)
    invalidateKugouCache()
    return true
  }
  if (provider === 'netease') {
    await NC.manipulateTracks(playlistId, [trackId], cookie, 'add')
    return true
  }
  if (provider === 'qq') {
    const raw = rawSongs.get(`qq:${trackId}`) || (await QQ.getSongInfoByMid(trackId, cookie))
    await QQ.addSongToPlaylist(raw, Number(playlistId) || 0, 0, cookie)
    return true
  }
  return false
}
