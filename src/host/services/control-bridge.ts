import { randomUUID } from 'node:crypto'
import type { ControlAck, ControlCommand, PlayerRuntimeSnapshot } from '../../shared/types.ts'
import type { SseHub } from '../http/sse.ts'

const MAX_FALLBACK_QUEUE = 10
const DEFAULT_ACK_TIMEOUT_MS = 3_500

interface PendingWaiter {
  resolve: (ack: ControlAck) => void
  timer: ReturnType<typeof setTimeout>
}

export interface ControlBridgeService {
  /** Dispatch a command via SSE and await execution acknowledgment from the active leader tab. */
  dispatch: (
    input: Omit<ControlCommand, 'cmdId' | 'at'>,
    options?: { timeoutMs?: number },
  ) => Promise<ControlAck>
  /** Called by the Web client (`POST /music/control/ack`) after executing a command. */
  acknowledge: (ack: ControlAck) => boolean
  /** Update the latest runtime snapshot reported by the active player tab. */
  updateState: (snapshot: PlayerRuntimeSnapshot) => void
  /** Read the freshest known runtime state (queries active tab via SSE if connected). */
  queryState: (timeoutMs?: number) => Promise<PlayerRuntimeSnapshot | null>
  /** Legacy fallback queue drain for older polling clients (`GET /music/control/pending`). */
  takeFallbackPending: () => ControlCommand[]
  dispose: () => void
}

export function createControlBridge(sse: SseHub): ControlBridgeService {
  const waiters = new Map<string, PendingWaiter>()
  const fallbackQueue: ControlCommand[] = []
  let lastSnapshot: PlayerRuntimeSnapshot | null = null

  function dispatch(
    input: Omit<ControlCommand, 'cmdId' | 'at'>,
    options: { timeoutMs?: number } = {},
  ): Promise<ControlAck> {
    const cmdId = randomUUID()
    const command: ControlCommand = {
      ...input,
      cmdId,
      at: Date.now(),
    }

    if (sse.clientCount() === 0) {
      // Queue briefly for fallback polling or delayed reconnect, but report honestly.
      if (command.action !== 'state_query') {
        fallbackQueue.push(command)
        while (fallbackQueue.length > MAX_FALLBACK_QUEUE) fallbackQueue.shift()
      }
      return Promise.resolve({
        cmdId,
        ok: false,
        message: '当前没有连接到 DSH 音乐客户端（请先在浏览器中打开 DSH 页面）',
        state: lastSnapshot ?? undefined,
      })
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_ACK_TIMEOUT_MS
    return new Promise<ControlAck>((resolve) => {
      const timer = setTimeout(() => {
        waiters.delete(cmdId)
        resolve({
          cmdId,
          ok: false,
          message: '音乐客户端响应超时（可能所有标签页均已休眠或未就绪）',
          state: lastSnapshot ?? undefined,
        })
      }, timeoutMs)
      timer.unref?.()
      waiters.set(cmdId, { resolve, timer })
      sse.broadcast({ type: 'control.command', command })
    })
  }

  function acknowledge(ack: ControlAck): boolean {
    if (ack.state) lastSnapshot = ack.state
    const waiter = waiters.get(ack.cmdId)
    if (!waiter) return false
    clearTimeout(waiter.timer)
    waiters.delete(ack.cmdId)
    waiter.resolve(ack)
    return true
  }

  return {
    dispatch,
    acknowledge,
    updateState(snapshot) {
      lastSnapshot = snapshot
    },
    async queryState(timeoutMs = 1500) {
      if (sse.clientCount() === 0) return lastSnapshot
      const ack = await dispatch({ action: 'state_query' }, { timeoutMs })
      return ack.state ?? lastSnapshot
    },
    takeFallbackPending() {
      return fallbackQueue.splice(0, fallbackQueue.length)
    },
    dispose() {
      for (const [cmdId, waiter] of waiters) {
        clearTimeout(waiter.timer)
        waiter.resolve({ cmdId, ok: false, message: '插件已卸载' })
      }
      waiters.clear()
      fallbackQueue.length = 0
    },
  }
}
