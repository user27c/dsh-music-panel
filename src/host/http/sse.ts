import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { SseEvent } from '../../shared/types.ts'

interface SseClient {
  id: string
  res: ServerResponse
}

export interface SseHub {
  connect: (req: IncomingMessage, res: ServerResponse) => void
  broadcast: (event: SseEvent) => void
  clientCount: () => number
  closeAll: () => void
}

const HEARTBEAT_MS = 25_000

export function createSseHub(): SseHub {
  const clients = new Map<string, SseClient>()

  const heartbeat = setInterval(() => {
    for (const [id, client] of clients) {
      if (client.res.writableEnded || client.res.destroyed) {
        clients.delete(id)
        continue
      }
      try {
        client.res.write(': ping\n\n')
      } catch {
        clients.delete(id)
      }
    }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()

  function sendRaw(client: SseClient, event: SseEvent): boolean {
    if (client.res.writableEnded || client.res.destroyed) return false
    try {
      client.res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      return true
    } catch {
      return false
    }
  }

  return {
    connect(req, res) {
      const id = randomUUID()
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      const client: SseClient = { id, res }
      clients.set(id, client)
      sendRaw(client, { type: 'connected', clientId: id, at: Date.now() })

      const cleanup = () => {
        clients.delete(id)
      }
      req.on('close', cleanup)
      res.on('close', cleanup)
      res.on('error', cleanup)
    },

    broadcast(event) {
      for (const [id, client] of clients) {
        if (!sendRaw(client, event)) {
          clients.delete(id)
        }
      }
    },

    clientCount() {
      return clients.size
    },

    closeAll() {
      clearInterval(heartbeat)
      for (const client of clients.values()) {
        try {
          if (!client.res.writableEnded && !client.res.destroyed) client.res.end()
        } catch {
          // Ignore already-closed sockets.
        }
      }
      clients.clear()
    },
  }
}
