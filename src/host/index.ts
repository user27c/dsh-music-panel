/**
 * Host entry point for dsh-music-panel (DSH Sonic Space v2).
 *
 * Composition root only: wires settings, SQLite unified database, domain services,
 * HTTP router (`/music/*`), SSE hub (`/music/events`), and the 5-tool AI suite.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { createSettings } from './storage/settings.ts'
import { createProviderStore } from './storage/provider-store.ts'
import { createMusicDatabase } from './storage/db.ts'
import { createSseHub } from './http/sse.ts'
import { createControlBridge } from './services/control-bridge.ts'
import { createUserStateService } from './services/user-state.ts'
import { createPlaylistService } from './services/playlists.ts'
import { createLibraryService } from './services/library.ts'
import { createOnlineCacheService } from './services/online-cache.ts'
import { createMusicRouter, PREFIX } from './http/router.ts'
import { registerMusicTools } from './tools/index.ts'

export const name = 'music'
export const inject = ['webServer']

interface WebServerLike {
  register: (route: {
    kind: 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  }) => (() => void) | void
}

interface HostContextLike {
  webServer: WebServerLike
  get?: (service: string) => unknown
  effect: (fn: () => (() => void) | void, label?: string) => void
}

export function apply(
  ctx: HostContextLike,
  rawConfig?: { roots?: string[]; depth?: number; extensions?: string[]; dshHome?: string },
): void {
  const config = rawConfig !== null && typeof rawConfig === 'object' ? rawConfig : {}
  const settings = createSettings({ dshHome: config.dshHome, seed: config })
  const musicDb = createMusicDatabase({ dir: settings.dir })
  const providerStore = createProviderStore({ dir: settings.dir })
  const sse = createSseHub()
  const control = createControlBridge(sse)
  const userState = createUserStateService(musicDb)
  const playlists = createPlaylistService(musicDb, userState)
  const library = createLibraryService({
    getSettings: settings.read,
    musicDb,
    userState,
    dataDir: settings.dir,
  })
  const onlineCache = createOnlineCacheService({
    dir: settings.dir,
    musicDb,
    sse,
  })

  // One-time background backfill of disk cache into SQLite index so cache badges appear instantly.
  void onlineCache.syncIndexFromDisk().catch(() => {})

  const handle = createMusicRouter({
    settings,
    providerStore,
    library,
    onlineCache,
    userState,
    playlists,
    control,
    sse,
    musicDb,
  })

  ctx.effect(() => {
    const disposeRoute = ctx.webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: handle,
    })
    return () => {
      if (typeof disposeRoute === 'function') disposeRoute()
      control.dispose()
      sse.closeAll()
      musicDb.close()
    }
  }, 'music-host-runtime')

  registerMusicTools(ctx, {
    settings,
    providerStore,
    library,
    userState,
    playlists,
    control,
  })
}
