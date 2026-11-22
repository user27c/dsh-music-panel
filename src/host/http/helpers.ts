import type { IncomingMessage, ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { SUPPORTED_EXTENSIONS, extensionOf, mimeOf } from '../../shared/config.ts'
import type { ApiError, OnlineProvider } from '../../shared/types.ts'
import { readCover } from '../media/meta.js'

const MAX_BODY_BYTES = 128 * 1024

export const ONLINE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const ONLINE_REFERERS: Record<OnlineProvider, string> = {
  netease: 'https://music.163.com/',
  qq: 'https://y.qq.com/',
  kugou: 'https://www.kugou.com/',
}

export function onlineReferer(provider: OnlineProvider): string {
  return ONLINE_REFERERS[provider] || 'https://www.kugou.com/'
}

export function isAllowedCoverHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase()
  return (
    host.endsWith('.gtimg.cn') ||
    host.endsWith('.qq.com') ||
    host.endsWith('.126.net') ||
    host.endsWith('.kugou.com') ||
    host.endsWith('.kgimg.com')
  )
}

export function coverRefererFor(hostname: string): string {
  const host = String(hostname || '').toLowerCase()
  if (host.endsWith('.126.net')) return 'https://music.163.com/'
  if (host.endsWith('.kugou.com') || host.endsWith('.kgimg.com')) return 'https://www.kugou.com/'
  return 'https://y.qq.com/'
}

export function isLoopback(req: IncomingMessage): boolean {
  const address = req.socket?.remoteAddress
  if (address === undefined) return true
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address.startsWith('127.')
  )
}

export function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  const host = req.headers.host
  if (typeof host !== 'string' || host === '') return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

export function fail(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  extra?: Pick<ApiError, 'retryable' | 'action'>,
): void {
  sendJson(res, status, { ok: false, error: { code, message, ...extra } })
}

export function readJson<T = Record<string, unknown>>(req: IncomingMessage, cap = MAX_BODY_BYTES): Promise<T> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > cap) {
        rejectBody(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolveBody((text === '' ? {} : JSON.parse(text)) as T)
      } catch {
        rejectBody(new Error('invalid json'))
      }
    })
    req.on('error', rejectBody)
  })
}

export function queryOf(req: IncomingMessage): URLSearchParams {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root.toLowerCase(), target.toLowerCase())
  if (rel === '') return true
  return !rel.startsWith('..') && !isAbsolute(rel)
}

export async function resolveTrack(raw: unknown, roots: readonly string[]): Promise<string | null> {
  if (typeof raw !== 'string' || raw === '') return null
  const stripped = raw.startsWith('local:') ? raw.slice(6) : raw
  let real: string
  try {
    real = await realpath(resolve(stripped))
  } catch {
    return null
  }
  if (!SUPPORTED_EXTENSIONS.includes(extensionOf(real))) return null
  const lowered = real.toLowerCase()
  for (const root of roots) {
    let realRoot: string
    try {
      realRoot = await realpath(resolve(root))
    } catch {
      continue
    }
    if (isInside(realRoot, lowered)) return real
  }
  return null
}

export function parseRange(
  header: string | undefined,
  size: number,
): null | { invalid: true } | { invalid?: false; start: number; end: number } {
  if (typeof header !== 'string' || header === '') return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return null
  let start = match[1] === '' ? null : Number(match[1])
  let end = match[2] === '' ? null : Number(match[2])
  if (start === null && end === null) return null
  if (start === null) {
    start = Math.max(size - (end ?? 0), 0)
    end = size - 1
  } else if (end === null) {
    end = size - 1
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return { invalid: true }
  }
  return { start, end: Math.min(end, size - 1) }
}

export function pipeFile(stream: ReturnType<typeof createReadStream>, req: IncomingMessage, res: ServerResponse): void {
  stream.on('error', () => {
    if (!res.writableEnded) {
      try {
        res.destroy()
      } catch {
        // Already gone.
      }
    }
  })
  req.on('close', () => {
    if (!stream.destroyed) stream.destroy()
  })
  stream.pipe(res)
}

export async function sendLocalStream(req: IncomingMessage, res: ServerResponse, file: string): Promise<void> {
  const info = await stat(file)
  const size = info.size
  const common = {
    'content-type': mimeOf(file),
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=0, must-revalidate',
  }
  if (size === 0 || req.method === 'HEAD') {
    res.writeHead(200, { ...common, 'content-length': size })
    res.end()
    return
  }
  const range = parseRange(req.headers.range, size)
  if (range?.invalid) {
    res.writeHead(416, { ...common, 'content-range': `bytes */${size}` })
    res.end()
    return
  }
  if (!range || (range.start === 0 && range.end === size - 1)) {
    res.writeHead(200, { ...common, 'content-length': size })
    pipeFile(createReadStream(file), req, res)
    return
  }
  res.writeHead(206, {
    ...common,
    'content-length': range.end - range.start + 1,
    'content-range': `bytes ${range.start}-${range.end}/${size}`,
  })
  pipeFile(createReadStream(file, { start: range.start, end: range.end }), req, res)
}

export async function sendLocalCover(res: ServerResponse, file: string): Promise<void> {
  const info = await stat(file)
  const cover = (await readCover(file, info.mtimeMs)) as { mime: string; data: Buffer } | null
  if (!cover) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end('no cover')
    return
  }
  res.writeHead(200, {
    'content-type': cover.mime,
    'content-length': cover.data.length,
    'cache-control': 'private, max-age=86400, immutable',
    etag: `"${info.size.toString(16)}-${Math.round(info.mtimeMs).toString(16)}"`,
  })
  res.end(cover.data)
}

export async function validateRoots(list: unknown[]): Promise<{ good: string[]; bad: string[] }> {
  const good: string[] = []
  const bad: string[] = []
  for (const raw of list) {
    if (typeof raw !== 'string' || raw.trim() === '') continue
    const abs = resolve(raw.trim())
    try {
      const info = await stat(abs)
      if (info.isDirectory()) good.push(abs)
      else bad.push(abs)
    } catch {
      bad.push(abs)
    }
  }
  return { good, bad }
}
