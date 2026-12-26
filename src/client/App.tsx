/**
 * Main MusicPanel ("DSH Sonic Space v2"):
 * - Two-tier spatial architecture: Left collapsible rail (208px -> 58px -> Drawer) + Context Topbar + Viewport
 * - Single unified search box with Cmd/Ctrl+K focus
 * - Follower-tab Takeover banner when another browser tab leads audio
 * - Keyboard shortcuts strictly isolated from input/textarea/contenteditable focus
 * - Floating Glass Dock + Immersive NowPlaying Stage + ModalsHost + ToastHost
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { audioEngine } from './engine/audio-engine.ts'
import { tabCoordinator } from './engine/tab-coordinator.ts'
import { sourceLabel, t } from './i18n.ts'
import { libraryStore, navStore, prefsStore, useStore } from './store/stores.ts'
import {
  BarChartIcon,
  ClockIcon,
  CloseIcon,
  CloudIcon,
  CompassIcon,
  FolderIcon,
  HeartIcon,
  MenuIcon,
  MusicNoteIcon,
  PlaylistIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
} from './components/ui/Icons.tsx'
import { ToastHost } from './components/ui/Primitives.tsx'
import { FloatingDock } from './components/player/FloatingDock.tsx'
import { getDshAudioHub, notifyDshAudioHub } from './widgets/ShellWidgets.tsx'
import { NowPlayingStage } from './components/now-playing/NowPlayingStage.tsx'
import { ModalsHost } from './modals/ModalsHost.tsx'
import { DiscoverView } from './views/DiscoverView.tsx'
import { SearchView } from './views/SearchView.tsx'
import { FavoritesView } from './views/FavoritesView.tsx'
import { RecentView } from './views/RecentView.tsx'
import { LocalLibraryView } from './views/LocalLibraryView.tsx'
import { CloudPlaylistView, TopListView, UserPlaylistView } from './views/PlaylistView.tsx'
import { StatsView } from './views/StatsView.tsx'
import { SettingsView } from './views/SettingsView.tsx'

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable
}

export function MusicPanel() {
  const nav = useStore(navStore)
  const lib = useStore(libraryStore)
  const prefs = useStore(prefsStore)
  const playback = useSyncExternalStore(audioEngine.subscribeState, audioEngine.getState, audioEngine.getState)
  const searchRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [showAllCloud, setShowAllCloud] = useState(false)
  const [syncingCloud, setSyncingCloud] = useState(false)

  useEffect(() => {
    if (!lib.initialized) {
      void libraryStore.bootstrap()
    }
  }, [lib.initialized])

  useEffect(() => {
    const hub = getDshAudioHub()
    if (!hub.ximalayaPlaying && hub.musicHasTrack && hub.activeSource !== 'music') {
      hub.activeSource = 'music'
      notifyDshAudioHub()
    }
  }, [])

  // Isolated panel keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        if (rootRef.current && rootRef.current.offsetParent !== null) {
          e.preventDefault()
          searchRef.current?.focus()
        }
        return
      }
      if (isEditableTarget(e.target)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.code === 'Space') {
        e.preventDefault()
        audioEngine.toggle()
      } else if (e.key === 'ArrowRight') {
        audioEngine.seek(audioEngine.getTime().currentTime + 5)
      } else if (e.key === 'ArrowLeft') {
        audioEngine.seek(audioEngine.getTime().currentTime - 5)
      } else if (e.key.toLowerCase() === 'l' && playback.currentTrack) {
        navStore.openNowPlaying(!navStore.getSnapshot().nowPlayingOpen)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [playback.currentTrack])

  const route = nav.route
  const cloudEntries = lib.config.onlineSources.flatMap((src) =>
    (lib.cloudPlaylists[src] || []).map((pl) => ({ provider: src, pl })),
  )

  return (
    <div
      ref={rootRef}
      className={`mp-root ${nav.nowPlayingOpen ? 'is-stage-open' : ''}`}
      data-density={prefs.density}
    >
      {/* Mobile Drawer Backdrop */}
      {nav.railDrawerOpen ? (
        <div className="mp-rail-backdrop" onClick={() => navStore.setRailDrawer(false)} />
      ) : null}

      {/* Left Spatial Navigation Rail */}
      <nav className={`mp-rail mp-scroll ${nav.railDrawerOpen ? 'is-drawer-open' : ''}`} aria-label="音乐导航">
        <div className="mp-rail-brand">
          <div className="mp-rail-brand-title">
            <span className="mp-rail-brand-icon">
              <MusicNoteIcon size={14} />
            </span>
            <span className="mp-rail-brand-text">Sonic Space</span>
          </div>
        </div>

        {/* Primary Discovery & Library */}
        <div className="mp-rail-section">
          <button
            type="button"
            className={`mp-rail-item ${route.view === 'discover' || route.view === 'toplist' ? 'is-active' : ''}`}
            onClick={() => navStore.navigate({ view: 'discover' })}
            title={t('nav.discover')}
          >
            <span className="mp-rail-item-icon">
              <CompassIcon size={16} />
            </span>
            <span className="mp-rail-item-label">{t('nav.discover')}</span>
          </button>

          <button
            type="button"
            className={`mp-rail-item ${route.view === 'favorites' ? 'is-active' : ''}`}
            onClick={() => navStore.navigate({ view: 'favorites' })}
            title={t('nav.favorites')}
          >
            <span className="mp-rail-item-icon">
              <HeartIcon size={16} />
            </span>
            <span className="mp-rail-item-label">{t('nav.favorites')}</span>
            {lib.likedTracks.length > 0 ? <span className="mp-rail-item-count">{lib.likedTracks.length}</span> : null}
          </button>

          <button
            type="button"
            className={`mp-rail-item ${route.view === 'recent' ? 'is-active' : ''}`}
            onClick={() => navStore.navigate({ view: 'recent' })}
            title={t('nav.recent')}
          >
            <span className="mp-rail-item-icon">
              <ClockIcon size={16} />
            </span>
            <span className="mp-rail-item-label">{t('nav.recent')}</span>
          </button>

          <button
            type="button"
            className={`mp-rail-item ${route.view === 'local' ? 'is-active' : ''}`}
            onClick={() => navStore.navigate({ view: 'local' })}
            title={t('nav.local')}
          >
            <span className="mp-rail-item-icon">
              <FolderIcon size={16} />
            </span>
            <span className="mp-rail-item-label">{t('nav.local')}</span>
            {lib.localTracks.length > 0 ? <span className="mp-rail-item-count">{lib.localTracks.length}</span> : null}
          </button>

          <button
            type="button"
            className={`mp-rail-item ${route.view === 'stats' ? 'is-active' : ''}`}
            onClick={() => navStore.navigate({ view: 'stats' })}
            title={t('nav.stats')}
          >
            <span className="mp-rail-item-icon">
              <BarChartIcon size={16} />
            </span>
            <span className="mp-rail-item-label">{t('nav.stats')}</span>
          </button>
        </div>

        {/* Hybrid User Playlists */}
        <div className="mp-rail-section mp-rail-playlists">
          <div className="mp-rail-heading">
            <span>{t('nav.playlists')}</span>
            <button
              type="button"
              className="mp-rail-heading-btn"
              title={t('nav.newPlaylist')}
              onClick={() => navStore.openModal({ kind: 'create-playlist' })}
            >
              <PlusIcon size={13} />
            </button>
          </div>
          {lib.userPlaylists.map((pl) => (
            <button
              key={pl.id}
              type="button"
              className={`mp-rail-item ${route.view === 'user-playlist' && route.id === pl.id ? 'is-active' : ''}`}
              onClick={() => navStore.navigate({ view: 'user-playlist', id: pl.id })}
            >
              <span className="mp-rail-item-icon">
                <PlaylistIcon size={15} />
              </span>
              <span className="mp-rail-item-label">{pl.name}</span>
              <span className="mp-rail-item-count">{pl.trackCount}</span>
            </button>
          ))}
        </div>

        {/* Cloud Playlists */}
        {cloudEntries.length > 0 ? (
          <div className="mp-rail-section mp-rail-playlists">
            <div className="mp-rail-heading">
              <span>{t('nav.cloudPlaylists')}</span>
              <button
                type="button"
                className="mp-rail-heading-btn"
                title="同步云端歌单列表"
                disabled={syncingCloud}
                onClick={() => {
                  setSyncingCloud(true)
                  void Promise.all(
                    lib.config.onlineSources
                      .filter((src) => lib.providers[src]?.loggedIn)
                      .map((src) => libraryStore.refreshCloudPlaylists(src, true)),
                  ).finally(() => setSyncingCloud(false))
                }}
              >
                <RefreshIcon size={12} />
              </button>
            </div>
            {(showAllCloud ? cloudEntries : cloudEntries.slice(0, 20)).map(({ provider, pl }) => (
              <button
                key={`${provider}:${pl.id}`}
                type="button"
                className={`mp-rail-item ${route.view === 'cloud-playlist' && route.id === pl.id && route.provider === provider ? 'is-active' : ''}`}
                title={`${sourceLabel(provider)} · ${pl.name}`}
                onClick={() =>
                  navStore.navigate({
                    view: 'cloud-playlist',
                    provider,
                    id: pl.id,
                    name: pl.name,
                    kind: pl.kind,
                  })
                }
              >
                <span className="mp-rail-item-icon">
                  <CloudIcon size={14} />
                </span>
                <span className="mp-rail-item-label">{pl.name}</span>
                {pl.trackCount > 0 ? <span className="mp-rail-item-count">{pl.trackCount}</span> : null}
              </button>
            ))}
            {cloudEntries.length > 20 ? (
              <button
                type="button"
                className="mp-rail-item"
                style={{ opacity: 0.75, fontSize: 12 }}
                onClick={() => setShowAllCloud((v) => !v)}
              >
                <span className="mp-rail-item-label">
                  {showAllCloud ? '收起部分歌单' : `展开全部（共 ${cloudEntries.length} 个）`}
                </span>
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Bottom Settings */}
        <div className="mp-rail-footer">
          <button
            type="button"
            className={`mp-rail-item ${route.view === 'settings' ? 'is-active' : ''}`}
            onClick={() => navStore.navigate({ view: 'settings' })}
            title={t('nav.settings')}
          >
            <span className="mp-rail-item-icon">
              <SettingsIcon size={16} />
            </span>
            <span className="mp-rail-item-label">{t('nav.settings')}</span>
          </button>
        </div>
      </nav>

      {/* Right Main Column */}
      <div className="mp-main">
        {/* Follower Tab Takeover Banner */}
        {!playback.isLeader ? (
          <div className="mp-follower-banner">
            <span>{t('player.followerNotice')}</span>
            <button
              type="button"
              className="mp-btn mp-btn-sm mp-btn-primary"
              onClick={() => tabCoordinator.requestTakeover()}
            >
              {t('player.takeover')}
            </button>
          </div>
        ) : null}

        {/* Unified Top Context Bar */}
        <header className="mp-topbar">
          <button
            type="button"
            className="mp-rail-toggle"
            aria-label="打开导航菜单"
            onClick={() => navStore.setRailDrawer(!nav.railDrawerOpen)}
          >
            <MenuIcon size={18} />
          </button>

          <form
            className="mp-search-box"
            onSubmit={(e) => {
              e.preventDefault()
              navStore.submitSearch(nav.searchInput)
            }}
          >
            <span className="mp-search-icon">
              <SearchIcon size={14} />
            </span>
            <input
              ref={searchRef}
              className="mp-search-input"
              placeholder={t('search.placeholder')}
              value={nav.searchInput}
              onChange={(e) => navStore.setSearchInput(e.target.value)}
            />
            {nav.searchInput ? (
              <button
                type="button"
                className="mp-search-clear"
                aria-label="清空搜索"
                onClick={() => navStore.setSearchInput('')}
              >
                <CloseIcon size={12} />
              </button>
            ) : null}
          </form>

          <div className="mp-topbar-actions">
            {playback.error ? (
              <span style={{ fontSize: 12, color: 'var(--mp-danger)' }}>{playback.error}</span>
            ) : null}
            <button
              type="button"
              className="mp-icon-btn"
              title={t('nav.settings')}
              onClick={() => navStore.navigate({ view: 'settings' })}
            >
              <SettingsIcon size={16} />
            </button>
          </div>
        </header>

        {/* Scrollable View Stage */}
        <main className="mp-viewport mp-scroll">
          {route.view === 'discover' ? <DiscoverView /> : null}
          {route.view === 'search' ? <SearchView query={route.query} /> : null}
          {route.view === 'favorites' ? <FavoritesView /> : null}
          {route.view === 'recent' ? <RecentView /> : null}
          {route.view === 'local' ? <LocalLibraryView /> : null}
          {route.view === 'stats' ? <StatsView /> : null}
          {route.view === 'settings' ? <SettingsView /> : null}
          {route.view === 'user-playlist' ? <UserPlaylistView id={route.id} /> : null}
          {route.view === 'cloud-playlist' ? (
            <CloudPlaylistView provider={route.provider} id={route.id} name={route.name} kind={route.kind} />
          ) : null}
          {route.view === 'toplist' ? <TopListView provider={route.provider} list={route.list} /> : null}
        </main>

        <FloatingDock />
      </div>

      <NowPlayingStage />
      <ModalsHost />
      <ToastHost />
    </div>
  )
}
