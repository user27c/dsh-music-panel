/**
 * Unified online-music provider facade.
 *
 * The per-platform modules (netease.js / qq.js / kugou.js) are ported from the
 * MIT-licensed `kendu76/dsh-music-player` project (see lib/providers/README.md).
 * They talk to the official client endpoints and return normalised song data;
 * this module keeps the raw search objects for platforms whose stream lookup
 * needs the full object (KuGou), and exposes one small API to the Host routes.
 *
 * @module dsh-music-panel/providers
 */

import * as NC from './netease.js'
import * as QQ from './qq.js'
import * as KG from './kugou.js'

export const PROVIDERS = ['netease', 'qq', 'kugou']

const MAX_RAW_SONGS = 5000
const rawSongs = new Map()

function rememberSong(key, song) {
  if (rawSongs.has(key)) rawSongs.delete(key)
  rawSongs.set(key, song)
  while (rawSongs.size > MAX_RAW_SONGS) {
    const oldest = rawSongs.keys().next().value
    if (oldest === undefined) break
    rawSongs.delete(oldest)
  }
}

/** QQ `filename` prefix → the quality the server actually granted. */
const QQ_QUALITY = {
  Q000: '无损',
  Q001: '无损',
  AI00: '无损',
  F000: '无损',
  O801: 'OGG',
  M800: '320k',
  M500: '128k',
}

function shape(provider, song) {
  const id = provider === 'qq' ? song.songmid : song.id
  const payType = Number(song.payType) || 0
  const payplay = Number(song.payplay) || 0
  const fee = Number(song.fee) || 0
  const privilege = Number(song.privilege) || 0
  let qualityHint = ''
  if (provider === 'qq' && (payplay === 1 || (song.pay && Number(song.pay.payplay) === 1))) qualityHint = 'VIP'
  if (provider === 'kugou' && (payType > 0 || privilege > 0)) qualityHint = 'VIP'
  if (provider === 'netease' && fee === 1) qualityHint = 'VIP'
  const albumMid = String(song.albummid || '').trim()
  const coverUrl =
    song.cover ||
    (albumMid !== '' ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + albumMid + '.jpg' : '')
  return {
    provider,
    id: String(id ?? ''),
    title: song.title || '',
    artist: Array.isArray(song.artists) ? song.artists.join(' / ') : '',
    album: song.album || '',
    durationSec: Number(song.interval) || 0,
    coverUrl,
    qualityHint,
    // 歌单（云歌单）内的收藏位次信息：addedAt=收藏时间（ms）、fileId=云歌单条目号、
    // orderIndex=云端倒序位。前端排序要用，缺省 0 表示该来源不提供。
    addedAt: Number(song.addedAt) || 0,
    fileId: Number(song.fileId) || 0,
    orderIndex: Number(song.orderIndex) || 0,
  }
}

/**
 * @param {'netease'|'qq'|'kugou'} provider
 * @param {string} query
 * @param {string} [cookie]
 */
export async function search(provider, query, cookie = '') {
  const text = String(query ?? '').trim()
  if (text === '') return []
  if (provider === 'netease') {
    const { results } = await NC.search(text, cookie)
    return (results || []).map((song) => {
      rememberSong('netease:' + song.id, song)
      return shape('netease', song)
    })
  }
  if (provider === 'qq') {
    const { results } = await QQ.search(text, cookie)
    return (results || []).map((song) => {
      rememberSong('qq:' + song.songmid, song)
      return shape('qq', song)
    })
  }
  if (provider === 'kugou') {
    const { results } = await KG.search(text, cookie)
    return (results || []).map((song) => {
      rememberSong('kugou:' + song.id, song)
      return shape('kugou', song)
    })
  }
  throw new Error('未知平台：' + provider)
}

/**
 * Resolve a playable URL for one song id (cookies unlock higher quality).
 * @returns {Promise<{ url: string, quality: string }>}
 */
export async function resolveStream(provider, id, cookie = '', session = {}, quality = 'high') {
  if (provider === 'netease') {
    const dl = await NC.getDownloadURL(id, cookie, quality)
    return { url: dl.url || '', quality: dl.quality || '' }
  }
  if (provider === 'qq') {
    const dl = await QQ.getDownloadURL(id, cookie, quality)
    const prefix = String(dl.filename || '').slice(0, 4)
    return { url: dl.url || '', quality: QQ_QUALITY[prefix] || '' }
  }
  if (provider === 'kugou') {
    const song = rawSongs.get('kugou:' + id) || { hash: id }
    const ready = await ensureKugouDevice(session || {})
    const prefer =
      quality === 'standard'
        ? ['128', '320']
        : quality === 'high'
          ? ['320', '128']
          : ['flac', 'high', '320', '128']
    const dl = await KG.getDownloadURL(song, ready, prefer)
    return {
      url: dl.url || '',
      quality: dl.quality || '',
      ...(ready.dfid && ready.dfid !== (session && session.dfid) ? { dfid: ready.dfid } : {}),
    }
  }
  throw new Error('未知平台：' + provider)
}

/**
 * 发现类内容（每日推荐 / 听歌历史）。目前只有酷狗有对应接口。
 * @param {'daily'|'history'} kind
 * @returns {Promise<{name: string, songs: object[]}>} songs 已按 shape() 整形
 */
export async function discover(provider, kind, session = {}) {
  if (provider !== 'kugou') throw new Error('该来源暂不支持每日推荐/听歌历史')
  let name = ''
  let songs = []
  if (kind === 'daily') {
    name = '每日推荐'
    songs = await KG.getDailyRecommend(session)
  } else if (kind === 'history') {
    name = '听歌历史'
    songs = await KG.getListenHistory(session)
  } else {
    throw new Error('未知的发现类型：' + String(kind))
  }
  const shaped = songs.map((song) => {
    const item = shape(provider, song)
    rememberSong(provider + ':' + item.id, song)
    return item
  })
  return { name, songs: shaped }
}

/** Stable KuGou device identity (generated once, then persisted by the caller). */
export function createKugouDevice() {
  return KG.createDeviceIdentity()
}

/**
 * Read the signed-in KuGou profile (nickname + membership level). Used to backfill
 * sessions that were stored before the login flow started saving these fields.
 * @returns {Promise<{nickname: string, vipLevel: number}>}
 */
export async function kugouProfile(session = {}) {
  const me = await KG.getMyUserInfo(session)
  return { nickname: String(me.nickname || ''), vipLevel: Number(me.svipLevel) || 0 }
}

const kugouDevices = new Map()

/** KuGou stream lookup only works with a device identity registered by the platform. */
let kugouRegistered = { dfid: '', at: 0 }

async function ensureKugouDevice(session) {
  const now = Date.now()
  if (session.dfid !== '' && session.dfid === kugouRegistered.dfid && now - kugouRegistered.at < 30 * 60 * 1000) {
    return session
  }
  try {
    const reg = await KG.registerDevice(session)
    if (reg && reg.dfid) {
      kugouRegistered = { dfid: reg.dfid, at: now }
      return { ...session, dfid: reg.dfid }
    }
  } catch {
    /* fall back to the stored identity */
  }
  return session
}

/**
 * Start a QR login. Returns the key to poll plus the QR image data URL.
 * @param {'netease'|'qq'|'kugou'} provider
 * @param {{ mid?: string, dfid?: string, guid?: string }} [session]
 */
export async function loginStart(provider, session = {}, mode = 'qq') {
  if (provider === 'netease') {
    const qr = await NC.createQRLogin()
    return { key: qr.key, imageDataUrl: qr.imageDataUrl || '', url: qr.url || '' }
  }
  if (provider === 'qq') {
    const qr = mode === 'wx' ? await QQ.createWXQRLogin() : await QQ.createQRLogin()
    return { key: qr.key, imageDataUrl: qr.imageDataUrl || '', url: '' }
  }
  if (provider === 'kugou') {
    let device = session.mid ? session : createKugouDevice()
    try {
      const reg = await KG.registerDevice(device)
      if (reg && reg.dfid) device = { ...device, dfid: reg.dfid }
    } catch {
      /* keep the generated identity; stream lookup may still work */
    }
    const qr = await KG.createQRLogin(device)
    kugouDevices.set('kugou', device)
    return { key: qr.key, imageDataUrl: qr.imageDataUrl || '', url: qr.url || '' }
  }
  throw new Error('未知平台：' + provider)
}

/**
 * Poll one QR login. On success returns the cookie (NetEase/QQ) or token
 * fields (KuGou); the caller persists them.
 */
export async function loginStatus(provider, key, mode = 'qq') {
  if (provider === 'netease') {
    const r = await NC.checkQRLogin(key)
    return { status: r.status, cookie: r.status === 'success' ? r.cookie || '' : '' }
  }
  if (provider === 'qq') {
    const r = mode === 'wx' ? await QQ.checkWXQRLogin(key) : await QQ.checkQRLogin(key)
    return { status: r.status, cookie: r.status === 'success' ? r.cookie || '' : '' }
  }
  if (provider === 'kugou') {
    const device = kugouDevices.get('kugou') || createKugouDevice()
    const r = await KG.checkQRLogin(key, device)
    const out = {
      status: r.status,
      cookie: '',
      token: r.tokenInfo ? String(r.tokenInfo.token || '') : '',
      userid: r.tokenInfo ? String(r.tokenInfo.userid || '') : '',
      vipType: r.tokenInfo ? String(r.tokenInfo.vip_type || '') : '',
      vipToken: r.tokenInfo ? String(r.tokenInfo.vip_token || '') : '',
      nickname: '',
      vipLevel: 0,
      device: { mid: device.mid, dfid: device.dfid || '', guid: device.guid || '' },
    }
    // 扫码应答只有 token/userid：昵称与会员档位要另外查一次资料（失败不影响登录）。
    if (r.status === 'success' && out.token !== '') {
      try {
        const me = await KG.getMyUserInfo({ ...device, token: out.token, userid: out.userid })
        out.nickname = String(me.nickname || '')
        out.vipLevel = Number(me.svipLevel) || 0
      } catch {
        /* keep the bare login */
      }
    }
    return out
  }
  throw new Error('未知平台：' + provider)
}

/**
 * Online lyric (LRC + optional translation). Unsupported combinations return
 * an empty lyric rather than throwing, so the player just shows "no lyrics".
 * @returns {Promise<{ lrc: string, translation: string }>}
 */
export async function lyric(provider, id, cookie = '') {
  try {
    if (provider === 'netease') {
      const res = await NC.getLyric(id, cookie)
      return { lrc: res.lyric || '', translation: res.trans || '' }
    }
    if (provider === 'qq') {
      const res = await QQ.getLyric(id, cookie)
      const base = res.lyric || ''
      if (res.trans && String(res.trans).trim() !== '') {
        return { lrc: base, translation: res.trans }
      }
      // QQ only exposes translations through the QRC endpoint (`data.trans`).
      try {
        const info = await QQ.getSongInfoByMid(id, cookie)
        const qrc = await QQ.getQrcLyric(
          {
            songid: info.songid,
            interval: info.interval,
            title: info.title,
            artist: info.artist,
            album: info.album,
          },
          cookie,
        )
        if (qrc && typeof qrc.translation === 'string' && qrc.translation.trim() !== '') {
          return { lrc: base, translation: qrc.translation }
        }
      } catch {
        /* fall through to the bilingual split */
      }
      const split = splitBilingual(base)
      return { lrc: split.lrc, translation: split.trans }
    }
    if (provider === 'kugou') {
      let baseLrc = ''
      try {
        const res = await KG.getLyric({ hash: id })
        baseLrc = res.lyric || ''
      } catch {
        baseLrc = ''
      }
      // KuGou keeps translations in the KRC stream, not in the plain LRC.
      let translation = ''
      try {
        const word = await KG.getWordLines({ hash: id })
        if (word && Array.isArray(word.lines)) {
          if (baseLrc === '' && word.lines.length > 0) {
            baseLrc = word.lines
              .map((line) => lrcTime(Number(line && line.t) || 0) + String((line && line.text) || ''))
              .join('\n')
          }
          if (Array.isArray(word.translations)) {
            const parts = []
            for (let index = 0; index < word.lines.length; index += 1) {
              const line = word.lines[index]
              const text = word.translations[index]
              if (typeof text !== 'string' || text.trim() === '') continue
              parts.push(lrcTime(Number(line && line.t) || 0) + text)
            }
            translation = parts.join('\n')
          }
        }
      } catch {
        /* no word-level translation: keep the plain lyric */
      }
      if (baseLrc === '') return { lrc: '', translation: '' }
      if (translation === '') {
        const split = splitBilingual(baseLrc)
        return { lrc: split.lrc, translation: split.trans }
      }
      return { lrc: baseLrc, translation }
    }
  } catch {
    return { lrc: '', translation: '' }
  }
  return { lrc: '', translation: '' }
}

// ── bilingual lyric splitter ─────────────────────────────────────────────
// Some providers put the translation on its own timestamped line right after
// the original (or share its timestamp). Detect which language class is the
// minority and emit it as translation lines.
function lyricClassOf(text) {
  const letters = (text.match(/[a-zA-Z]/g) || []).length
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length
  if (letters >= 3 && cjk === 0) return 'latin'
  if (cjk >= 2 && letters === 0) return 'cjk'
  return 'other'
}

function parseLrcLines(text) {
  const lines = []
  String(text || '')
    .split(/\r?\n/)
    .forEach((raw) => {
      const match = /^\[(\d{1,2}):(\d{1,2}(?:\.\d+)?)\](.*)$/.exec(raw.trim())
      if (match === null) return
      const t = Number(match[1]) * 60 + Number(match[2])
      if (!Number.isFinite(t)) return
      lines.push({ t, text: match[3].trim() })
    })
  return lines
}

export function lrcTime(t) {
  const totalMs = Math.round(Math.max(0, Number(t) || 0) * 1000)
  const minutes = Math.floor(totalMs / 60_000)
  const seconds = Math.floor((totalMs % 60_000) / 1000)
  const ms = totalMs % 1000
  return (
    '[' +
    String(minutes).padStart(2, '0') +
    ':' +
    String(seconds).padStart(2, '0') +
    '.' +
    String(ms).padStart(3, '0') +
    ']'
  )
}

function splitBilingual(text) {
  const lines = parseLrcLines(text)
  if (lines.length === 0) return { lrc: text, trans: '' }
  let latinCount = 0
  let cjkCount = 0
  let firstClass = null
  for (const line of lines) {
    const cls = lyricClassOf(line.text)
    if (cls === 'latin') {
      latinCount += 1
      if (firstClass === null) firstClass = 'latin'
    } else if (cls === 'cjk') {
      cjkCount += 1
      if (firstClass === null) firstClass = 'cjk'
    }
  }
  const mainClass = latinCount > cjkCount ? 'latin' : cjkCount > latinCount ? 'cjk' : firstClass
  if (mainClass === null || mainClass === undefined) return { lrc: text, trans: '' }
  const transClass = mainClass === 'latin' ? 'cjk' : 'latin'
  const kept = []
  const trans = []
  let lastKeepT = null
  let lastTransT = null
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
    lrc: kept.map((line) => lrcTime(line.t) + line.text).join('\n'),
    trans: trans.join('\n'),
  }
}

const KG_PLAYLIST_CACHE_TTL_MS = 5 * 60 * 1000
const kgPlaylistsCache = new Map()

export function invalidateKugouCache() {
  kgPlaylistsCache.clear()
}

function shapePlaylist(item) {
  return {
    provider: item.source || '',
    id: String(item.id || ''),
    name: item.name || '',
    cover: item.cover || '',
    trackCount: Number(item.trackCount) || 0,
    creator: item.creator || '',
    kind: item.kind || 'own',
    isDefault: item.isDefault === true || item.isLike === true,
    isLike: item.isLike === true,
  }
}

function rememberKugouPlaylists(session, items) {
  const uidKey = String((session && session.userid) || 'anon')
  const byId = new Map()
  for (const item of items || []) {
    if (item && item.id !== undefined && item.id !== '') byId.set(String(item.id), item)
  }
  kgPlaylistsCache.set(uidKey, { at: Date.now(), byId })
}

/**
 * The signed-in account's playlists (requires a login cookie / session).
 * @returns {Promise<{ provider: string, id: string, name: string, cover: string, trackCount: number, creator: string, kind: string, isDefault: boolean, isLike: boolean }[]>}
 */
export async function myPlaylists(provider, cookie = '', session = {}) {
  if (provider === 'netease') {
    return (await NC.getMyPlaylists(cookie)).map(shapePlaylist)
  }
  if (provider === 'qq') {
    return (await QQ.getMyPlaylists(cookie)).map(shapePlaylist)
  }
  if (provider === 'kugou') {
    const items = await KG.getMyPlaylists(session)
    rememberKugouPlaylists(session, items)
    return items.map(shapePlaylist)
  }
  throw new Error('未知平台：' + provider)
}

/**
 * One playlist's songs, normalised like search results.
 * @returns {Promise<{ name: string, cover: string, trackCount: number, songs: object[] }>}
 */
export async function playlistSongs(provider, id, cookie = '', session = {}) {
  let result
  if (provider === 'netease') {
    result = await NC.getPlaylistSongs(id, cookie)
  } else if (provider === 'qq') {
    result = await QQ.getPlaylistSongs(id, cookie)
  } else if (provider === 'kugou') {
    // "我的歌单" ids are cloud-playlist listids (not public specialids): use the
    // cloudlist endpoints. Collected playlists only list songs through
    // get_other_list_file_nofilt (the local copy is often empty).
    let songs = []
    let meta = { name: '', cover: '', trackCount: 0 }
    let matchedItem = null
    if (session && session.token) {
      const uidKey = String(session.userid || 'anon')
      const cached = kgPlaylistsCache.get(uidKey)
      if (cached && Date.now() - cached.at < KG_PLAYLIST_CACHE_TTL_MS && cached.byId.has(String(id))) {
        matchedItem = cached.byId.get(String(id))
      } else {
        try {
          const mine = await KG.getMyPlaylists(session)
          rememberKugouPlaylists(session, mine)
          matchedItem = (mine || []).find((entry) => String(entry.id) === String(id)) || null
        } catch {
          matchedItem = null
        }
      }
    }
    if (matchedItem) {
      meta = {
        name: matchedItem.name || '',
        cover: matchedItem.cover || '',
        trackCount: matchedItem.trackCount || 0,
      }
      if (matchedItem.kind === 'collect' && matchedItem.creatorGid) {
        songs = await KG.getCollectedPlaylistSongs(matchedItem.creatorGid, session)
      } else {
        songs = await KG.getMyPlaylistSongs(id, session)
      }
    } else {
      const detail = await KG.getPlaylistSongs(id, session)
      songs = detail.songs || []
      meta = { name: detail.name || '', cover: detail.cover || '', trackCount: detail.trackCount || 0 }
    }
    result = {
      name: meta.name,
      cover: meta.cover,
      trackCount: meta.trackCount || songs.length,
      songs,
    }
  } else {
    throw new Error('未知平台：' + provider)
  }
  const songs = (result.songs || []).map((song) => {
    const shaped = shape(provider, song)
    rememberSong(provider + ':' + shaped.id, song)
    return shaped
  })
  return {
    name: result.name || '',
    cover: result.cover || '',
    trackCount: Number(result.trackCount) || songs.length,
    songs,
  }
}
