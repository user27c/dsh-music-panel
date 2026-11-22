/**
 * Resident SSE Bridge (`EventSource('music/events')`) mounted in `AudioRuntimeHost` (`shell.overlay`).
 *
 * Ensures DSH AI Agent playback commands execute instantaneously even when the user is
 * chatting in another DSH panel and `MusicPanel` is NOT mounted.
 */

import type { ControlCommand, SseEvent } from '../../shared/types.ts'
import { API_BASE, musicApi } from '../api/music-client.ts'
import { audioEngine } from './audio-engine.ts'

export type SseEventHandler = (event: SseEvent) => void

class MusicSseBridge {
  private es: EventSource | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private backoffMs = 1000
  private running = false
  private listeners = new Set<SseEventHandler>()

  subscribe(fn: SseEventHandler): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  start(): () => void {
    if (this.running) return () => {}
    this.running = true
    this.connect()
    return () => this.stop()
  }

  stop(): void {
    this.running = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.es) {
      this.es.close()
      this.es = null
    }
  }

  private connect(): void {
    if (!this.running || typeof EventSource === 'undefined') return
    try {
      const es = new EventSource(`${API_BASE}events`, { withCredentials: true })
      this.es = es
      es.onopen = () => {
        this.backoffMs = 1000
      }
      es.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as SseEvent
          this.handleEvent(parsed)
        } catch {
          // ignore malformed keepalive
        }
      }
      es.onerror = () => {
        es.close()
        if (this.es === es) this.es = null
        if (!this.running) return
        const wait = this.backoffMs
        this.backoffMs = Math.min(15_000, this.backoffMs * 1.8)
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null
          this.connect()
        }, wait)
      }
    } catch {
      // ignore in environments without EventSource
    }
  }

  private handleEvent(event: SseEvent): void {
    if (event.type === 'control.command') {
      void this.executeControlCommand(event.command)
    }
    for (const fn of this.listeners) {
      try {
        fn(event)
      } catch {
        // isolate subscriber errors
      }
    }
  }

  async executeControlCommand(cmd: ControlCommand): Promise<void> {
    // Only the leader tab executes AI commands to avoid double playback/ACK races
    if (!audioEngine.getState().isLeader) return
    let ok = true
    let message = 'ok'
    try {
      switch (cmd.action) {
        case 'play_tracks':
        case 'play':
          if (Array.isArray(cmd.tracks) && cmd.tracks.length > 0) {
            await audioEngine.playTracks(cmd.tracks, cmd.startIndex ?? 0)
            message = `正在播放 ${cmd.tracks[cmd.startIndex ?? 0]?.title ?? ''}`
          } else {
            await audioEngine.resume()
            message = '已继续播放'
          }
          break
        case 'pause':
          audioEngine.pause()
          message = '已暂停'
          break
        case 'resume':
          await audioEngine.resume()
          message = '已恢复播放'
          break
        case 'toggle':
          audioEngine.toggle()
          message = audioEngine.getState().playing ? '已恢复播放' : '已暂停'
          break
        case 'next':
          audioEngine.next()
          message = '已切换下一首'
          break
        case 'previous':
          audioEngine.previous()
          message = '已切换上一首'
          break
        case 'seek':
          audioEngine.seek(Number(cmd.positionSec) || 0)
          message = '已跳转进度'
          break
        case 'set_volume':
          audioEngine.setVolume(Number(cmd.volume) || 0.8)
          message = '已调整音量'
          break
        case 'set_mode':
          audioEngine.setMode({ loop: cmd.loop, order: cmd.order })
          message = '已更新播放模式'
          break
        case 'insert_next':
          if (Array.isArray(cmd.tracks)) audioEngine.insertNext(cmd.tracks)
          message = '已加入下一首播放'
          break
        case 'enqueue':
          if (Array.isArray(cmd.tracks)) audioEngine.enqueue(cmd.tracks)
          message = '已加入队列末尾'
          break
        case 'sleep_timer':
          audioEngine.setSleepTimer(Number(cmd.minutes) || 0)
          message = cmd.minutes ? `已设置 ${cmd.minutes} 分钟定时停止` : '已取消定时停止'
          break
        case 'state_query':
          message = 'ok'
          break
      }
    } catch (err) {
      ok = false
      message = err instanceof Error ? err.message : String(err)
    }

    await musicApi
      .sendControlAck({
        cmdId: cmd.cmdId,
        ok,
        message,
        state: audioEngine.getRuntimeSnapshot(),
      })
      .catch(() => {})
  }
}

export const sseBridge = new MusicSseBridge()
