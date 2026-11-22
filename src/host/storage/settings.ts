import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { normalizeConfig } from '../../shared/config.ts'
import type { MusicConfig } from '../../shared/types.ts'
import { createSerialQueue, writeFileAtomic } from './json-store.ts'

export function expandHome(value: string): string {
  if (typeof value !== 'string' || value === '') return value
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

export function resolveDshHome(
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv =
    typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME : undefined
  return resolve(expandHome(configured ?? fromEnv ?? join(homedir(), '.dsh')))
}

export interface SettingsStore {
  readonly home: string
  readonly dir: string
  readonly file: string
  readonly seed: MusicConfig
  read: () => Promise<MusicConfig>
  write: (patch: Partial<MusicConfig>) => Promise<MusicConfig>
  invalidate: () => void
}

export function createSettings(options: { dshHome?: string; seed?: unknown } = {}): SettingsStore {
  const home = resolveDshHome(options.dshHome)
  const dir = join(home, 'music')
  const file = join(dir, 'settings.json')
  const base = normalizeConfig(options.seed)
  const enqueue = createSerialQueue()
  let cached: MusicConfig | undefined

  async function read(): Promise<MusicConfig> {
    if (cached !== undefined) return cached
    let saved: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        saved = parsed as Record<string, unknown>
      }
    } catch {
      // Missing or unreadable file: fall back to seed.
    }
    cached = normalizeConfig({ ...base, ...saved })
    return cached
  }

  function write(patch: Partial<MusicConfig>): Promise<MusicConfig> {
    return enqueue(async () => {
      const next = normalizeConfig({ ...base, ...(await read()), ...(patch ?? {}) })
      await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`)
      cached = next
      return next
    })
  }

  return {
    home,
    dir,
    file,
    seed: base,
    read,
    write,
    invalidate() {
      cached = undefined
    },
  }
}
