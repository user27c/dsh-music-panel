import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SettingsStore } from '../storage/settings.ts'
import type { ProviderStore } from '../storage/provider-store.ts'
import type { LibraryService } from '../services/library.ts'
import type { OnlineCacheService } from '../services/online-cache.ts'
import type { UserStateService } from '../services/user-state.ts'
import type { PlaylistService } from '../services/playlists.ts'
import type { ControlBridgeService } from '../services/control-bridge.ts'
import type { SseHub } from './sse.ts'
import type { MusicDatabase } from '../storage/db.ts'
import { fail, isLoopback, isSameOrigin, queryOf } from './helpers.ts'
import { createOnlineRoutes } from './routes-online.ts'
import { createLocalRoutes } from './routes-local.ts'
import { createUserRoutes } from './routes-user.ts'

export const PREFIX = '/music'

export interface RouterDeps {
  settings: SettingsStore
  providerStore: ProviderStore
  library: LibraryService
  onlineCache: OnlineCacheService
  userState: UserStateService
  playlists: PlaylistService
  control: ControlBridgeService
  sse: SseHub
  musicDb?: MusicDatabase
}

export function createMusicRouter(deps: RouterDeps) {
  const handleOnline = createOnlineRoutes(deps)
  const handleLocal = createLocalRoutes(deps)
  const handleUser = createUserRoutes(deps)

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (!isLoopback(req)) {
        fail(res, 403, 'NOT_LOOPBACK', '仅允许本机访问（远程访问已禁用音乐面板）')
        return
      }
      if (!isSameOrigin(req)) {
        fail(res, 403, 'BAD_ORIGIN', '跨站请求被拒绝')
        return
      }

      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) || '/' : url.pathname
      const method = (req.method ?? 'GET').toUpperCase()
      const params = queryOf(req)

      if (await handleUser(req, res, pathname, method, params)) return
      if (await handleOnline(req, res, pathname, method, params)) return
      if (await handleLocal(req, res, pathname, method, params)) return

      fail(res, 404, 'NO_ROUTE', `未知接口：${method} ${pathname}`)
    } catch (error) {
      fail(res, 500, 'INTERNAL', error instanceof Error ? error.message : String(error))
    }
  }
}
