/**
 * Cross-tab Leader Election + BroadcastChannel State Mirror & Takeover.
 *
 * - Uses `navigator.locks` when available so only one tab plays audio at a time.
 * - Leader broadcasts live playback snapshots over `BroadcastChannel('dsh-music-v2')`.
 * - Follower tabs display mirrored state, forward playback controls to leader,
 *   and support one-click "Take Over Here" (`requestTakeover`).
 */

import type { PlayerRuntimeSnapshot, UnifiedTrack } from '../../shared/types.ts'
import { audioEngine } from './audio-engine.ts'

const CHANNEL_NAME = 'dsh-music-v2'
const LOCK_NAME = 'dsh-music-panel.leader.v2'

type BroadcastMsg =
  | { type: 'state'; sender: string; snapshot: PlayerRuntimeSnapshot }
  | { type: 'cmd'; sender: string; action: string; payload?: Record<string, unknown> }
  | { type: 'takeover'; sender: string }
  | { type: 'ping'; sender: string }

class TabCoordinator {
  private readonly tabId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  private channel: BroadcastChannel | null = null
  private started = false
  private releaseLock: (() => void) | null = null

  start(): () => void {
    if (this.started) return () => {}
    this.started = true

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.channel = new BroadcastChannel(CHANNEL_NAME)
        this.channel.onmessage = (ev) => this.handleMessage(ev.data as BroadcastMsg)
      } catch {
        this.channel = null
      }
    }

    audioEngine.bindTabHooks(
      (snapshot) => {
        this.post({ type: 'state', sender: this.tabId, snapshot })
      },
      (action, payload) => {
        this.post({ type: 'cmd', sender: this.tabId, action, payload })
      },
    )

    this.acquireLock()
    this.post({ type: 'ping', sender: this.tabId })

    return () => {
      this.stop()
    }
  }

  private post(msg: BroadcastMsg): void {
    try {
      this.channel?.postMessage(msg)
    } catch {
      // ignore closed channel
    }
  }

  private acquireLock(): void {
    if (typeof navigator === 'undefined' || !navigator.locks || typeof navigator.locks.request !== 'function') {
      audioEngine.setLeader(true)
      return
    }
    const hold = () =>
      new Promise<void>((resolve) => {
        this.releaseLock = resolve
      })

    const becomeLeader = () => {
      audioEngine.setLeader(true)
      return hold()
    }

    navigator.locks
      .request(LOCK_NAME, { mode: 'exclusive', ifAvailable: true }, (lock) => {
        if (lock) return becomeLeader()
        audioEngine.setLeader(false)
        return navigator.locks.request(LOCK_NAME, becomeLeader)
      })
      .catch(() => {
        audioEngine.setLeader(true)
      })
  }

  requestTakeover(): void {
    this.post({ type: 'takeover', sender: this.tabId })
    // Fallback if previous leader tab crashed
    setTimeout(() => {
      if (!audioEngine.getState().isLeader) {
        audioEngine.setLeader(true)
        void audioEngine.restoreFromHost(false)
      }
    }, 450)
  }

  private handleMessage(msg: BroadcastMsg): void {
    if (!msg || msg.sender === this.tabId) return
    const isLeader = audioEngine.getState().isLeader

    if (msg.type === 'state') {
      if (!isLeader) {
        audioEngine.applyRemoteSnapshot(msg.snapshot)
      }
      return
    }

    if (msg.type === 'ping') {
      if (isLeader) {
        this.post({ type: 'state', sender: this.tabId, snapshot: audioEngine.getRuntimeSnapshot() })
      }
      return
    }

    if (msg.type === 'takeover') {
      if (isLeader) {
        audioEngine.flushOnHide()
        audioEngine.pause()
        audioEngine.setLeader(false)
        const release = this.releaseLock
        this.releaseLock = null
        release?.()
      }
      return
    }

    if (msg.type === 'cmd' && isLeader) {
      const p = msg.payload ?? {}
      switch (msg.action) {
        case 'play_tracks':
          if (Array.isArray(p.tracks)) {
            void audioEngine.playTracks(p.tracks as UnifiedTrack[], Number(p.startIndex) || 0)
          }
          break
        case 'play_index':
          void audioEngine.playIndex(Number(p.index) || 0, Number(p.startSec) || 0)
          break
        case 'resume':
          void audioEngine.resume()
          break
        case 'pause':
          audioEngine.pause()
          break
        case 'next':
          audioEngine.next()
          break
        case 'previous':
          audioEngine.previous()
          break
        case 'seek':
          audioEngine.seek(Number(p.positionSec) || 0)
          break
      }
    }
  }

  stop(): void {
    const release = this.releaseLock
    this.releaseLock = null
    release?.()
    try {
      this.channel?.close()
    } catch {
      // ignore
    }
    this.channel = null
    this.started = false
  }
}

export const tabCoordinator = new TabCoordinator()
