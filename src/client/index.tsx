/**
 * DSH Web Client Extension Entry Point (`lib/client.js`).
 *
 * Mounts 7 clean DSH shell seats:
 *   1. `shell.overlay` (`music-player`, order 15)               — Resident AudioRuntimeHost + SSE bridge
 *   2. `shell.overlay` (`music-queue`, order 16)                — Global docked QueueDrawer
 *   3. `sidebar.panellist` (`music`, order 20)                  — MusicNavBadge (slot-scoped, zero DOM hack)
 *   4. `main` (`music`)                                         — Full Sonic Space v2 MusicPanel
 *   5. `conversation.session.header.utilities` (order 5)        — HeaderNowPlayingPill (2-line lyric + controls)
 *   6. `conversation.input.dock` & `conversation.input.right`   — ComposerLyrics & ComposerCluster
 *   7. `plugins.row.config` (`dsh-music-panel#dsh-music-panel`) — Quick status & settings jump
 */

import tokensCss from './styles/tokens.css?raw'
import layoutCss from './styles/layout.css?raw'
import componentsCss from './styles/components.css?raw'
import playerCss from './styles/player.css?raw'
import widgetsCss from './styles/widgets.css?raw'

import { audioEngine } from './engine/audio-engine.ts'
import { DICTS, setHostLocale, t } from './i18n.ts'
import { bindDshLayoutService } from './store/stores.ts'
import { MusicPanel } from './App.tsx'
import { QueueDrawer } from './components/player/QueueDrawer.tsx'
import {
  AudioRuntimeHost,
  ComposerCluster,
  ComposerLyrics,
  HeaderNowPlayingPill,
  MusicNavBadge,
  PanelErrorBoundary,
  PluginQuickConfig,
  SilentBoundary,
} from './widgets/ShellWidgets.tsx'

const PANEL_ID = 'music'
const COMBINED_STYLE = [tokensCss, layoutCss, componentsCss, playerCss, widgetsCss].join('\n\n')

export interface DshClientContext {
  effect: (fn: () => void | (() => void), label?: string) => void
  slots: {
    inject: (name: string, register: () => void | (() => void)) => void | (() => void)
    register: (spec: Record<string, unknown>, component: (props?: Record<string, unknown>) => unknown) => void | (() => void)
  }
  locale?: {
    register?: (ns: string, dicts: Record<string, Record<string, string>>) => void | (() => void)
    bind?: (ns: string) => (key: string) => string
  }
  layout?: { selectPanel?: (id: string) => void }
  get?: (service: string) => unknown
}

export const name = 'dsh-music-panel'
export const inject = ['slots', 'locale']

export function apply(ctx: DshClientContext): void {
  // 1. Sync host language & register i18n dictionary
  try {
    const htmlLang = (typeof document !== 'undefined' && document.documentElement.getAttribute('lang')) || ''
    const lang = htmlLang.toLowerCase().startsWith('en') ? 'en' : 'zh'
    let bound: ((key: string) => string) | null = null
    if (ctx.locale && typeof ctx.locale.register === 'function') {
      ctx.effect(() => ctx.locale?.register?.('dsh-music-panel', DICTS), 'dsh-music:locale')
    }
    if (ctx.locale && typeof ctx.locale.bind === 'function') {
      bound = ctx.locale.bind('dsh-music-panel')
    }
    setHostLocale(lang, bound)
  } catch {
    // fallback to built-in dictionary
  }

  // 2. Capture DSH layout service for HeaderNowPlayingPill / PluginQuickConfig panel switching
  try {
    const layout = (ctx.layout ?? (typeof ctx.get === 'function' ? ctx.get('layout') : null)) as {
      selectPanel?: (id: string) => void
    } | null
    bindDshLayoutService(layout)
  } catch {
    bindDshLayoutService(null)
  }

  // 3. Inject design-system stylesheet once
  ctx.effect(() => {
    if (typeof document === 'undefined') return undefined
    const existing = document.head.querySelector('style[data-plugin="dsh-music-panel"]')
    if (existing) existing.remove()
    const style = document.createElement('style')
    style.dataset.plugin = 'dsh-music-panel'
    style.textContent = COMBINED_STYLE
    document.head.appendChild(style)
    return () => style.remove()
  }, 'dsh-music:styles')

  // 4. Gracefully pause & persist on HMR / plugin unload without destroying singleton queue
  ctx.effect(() => {
    return () => {
      audioEngine.suspend()
    }
  }, 'dsh-music:lifecycle')

  const mount = (
    seat: string,
    spec: Record<string, unknown>,
    component: (props?: Record<string, unknown>) => unknown,
  ) => {
    ctx.effect(() => {
      const dispose = ctx.slots.inject(seat, () => ctx.slots.register(spec, component))
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    }, `dsh-music:${seat}`)
  }

  // Resident audio + SSE host (executes AI commands even when MusicPanel is closed)
  mount('shell.overlay', { name: 'shell.overlay', id: 'music-player', order: 15 }, () => (
    <SilentBoundary>
      <AudioRuntimeHost />
    </SilentBoundary>
  ))

  // Global docked QueueDrawer
  mount('shell.overlay', { name: 'shell.overlay', id: 'music-queue', order: 16 }, () => (
    <SilentBoundary>
      <QueueDrawer />
    </SilentBoundary>
  ))

  // Sidebar navigation icon
  mount(
    'sidebar.panellist',
    {
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 20,
      label: () => t('nav.label'),
    },
    (owner?: Record<string, unknown>) => (
      <MusicNavBadge size={typeof owner?.size === 'number' ? owner.size : 18} />
    ),
  )

  // Full Sonic Space main panel
  mount('main', { name: 'main', key: PANEL_ID }, () => (
    <PanelErrorBoundary>
      <MusicPanel />
    </PanelErrorBoundary>
  ))

  // Conversation Header NowPlaying Pill
  mount(
    'conversation.session.header.utilities',
    { name: 'conversation.session.header.utilities', id: 'music-header-lyric', order: 5 },
    () => (
      <SilentBoundary>
        <HeaderNowPlayingPill />
      </SilentBoundary>
    ),
  )

  // Composer above lyrics & input-right cluster
  mount('conversation.input.dock', { name: 'conversation.input.dock', id: 'music-lyrics-above' }, () => (
    <SilentBoundary>
      <ComposerLyrics place="above" />
    </SilentBoundary>
  ))

  mount(
    'conversation.input.right',
    { name: 'conversation.input.right', id: 'music-composer-cluster', order: 10 },
    () => (
      <SilentBoundary>
        <ComposerCluster />
      </SilentBoundary>
    ),
  )

  // Plugin Manager quick config row
  mount(
    'plugins.row.config',
    { name: 'plugins.row.config', key: 'dsh-music-panel#dsh-music-panel' },
    () => (
      <SilentBoundary>
        <PluginQuickConfig />
      </SilentBoundary>
    ),
  )
}

