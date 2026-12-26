/**
 * Independent Full-Width Settings View (replaces the cramped 260px legacy popover):
 * 6 structured sections: Appearance, Lyrics, Playback, Online Accounts, Cache Manager, Local & Trash, AI & Onboarding.
 */

import { useEffect, useState } from 'react'
import type { CacheSongItem, OnlineProvider, OnlineQuality } from '../../shared/types.ts'
import { formatBytes } from '../../shared/track.ts'
import { musicApi } from '../api/music-client.ts'
import { sourceLabel, t } from '../i18n.ts'
import { libraryStore, navStore, prefsStore, useStore } from '../store/stores.ts'
import { CloudIcon, FolderIcon, PlusIcon, SettingsIcon, SparklesIcon, TrashIcon } from '../components/ui/Icons.tsx'
import { Dropdown, Switch } from '../components/ui/Primitives.tsx'

export function SettingsView() {
  const { config, providers, cache: rawCache } = useStore(libraryStore)
  const cache = rawCache ?? { files: 0, bytes: 0, maxBytes: 10 * 1024 * 1024 * 1024 }
  const prefs = useStore(prefsStore)
  const [cacheItems, setCacheItems] = useState<CacheSongItem[]>([])
  const [showCacheList, setShowCacheList] = useState(false)

  useEffect(() => {
    if (!showCacheList) return
    void musicApi
      .listCacheSongs()
      .then((res) => setCacheItems(res.items || []))
      .catch(() => {})
  }, [showCacheList, cache.files])

  const toggleOnlineSource = (src: OnlineProvider, enabled: boolean) => {
    const next = enabled
      ? [...new Set([...config.onlineSources, src])]
      : config.onlineSources.filter((s) => s !== src)
    void libraryStore.saveConfig({ onlineSources: next })
  }

  const removeRoot = (dir: string) => {
    void libraryStore.saveConfig({ roots: config.roots.filter((r) => r !== dir) })
  }

  const addRoot = (dir: string) => {
    if (config.roots.includes(dir)) return
    void libraryStore.saveConfig({ roots: [...config.roots, dir] })
  }

  return (
    <div>
      <div className="mp-view-header">
        <div>
          <h1 className="mp-view-title">{t('settings.title')}</h1>
          <p className="mp-view-subtitle">{t('settings.subtitle')}</p>
        </div>
        <button
          type="button"
          className="mp-btn"
          onClick={() => navStore.openModal({ kind: 'onboarding' })}
        >
          <SparklesIcon size={14} />
          功能引导
        </button>
      </div>

      <div className="mp-settings-grid">
        {/* 1. Online Sources & Accounts */}
        <section className="mp-settings-card">
          <h2 className="mp-settings-card-title">
            <CloudIcon size={16} />
            {t('settings.online')}
          </h2>

          {(['kugou', 'netease', 'qq'] as OnlineProvider[]).map((src) => {
            const enabled = config.onlineSources.includes(src)
            const info = providers[src]
            return (
              <div key={src} className="mp-setting-row">
                <div className="mp-setting-info">
                  <div className="mp-setting-label">
                    {sourceLabel(src)}
                    <span style={{ marginLeft: 8, fontSize: 11.5, color: info?.loggedIn ? 'var(--mp-success)' : 'var(--mp-text-3)' }}>
                      {info?.loggedIn ? `${t('common.loggedIn')} · ${info.nickname || '已认证'}` : t('common.notLoggedIn')}
                    </span>
                  </div>
                  <div className="mp-setting-desc">
                    {src === 'kugou'
                      ? '默认主力在线音源，支持逐字 KRC 歌词、日推、榜单与云端歌单'
                      : src === 'netease'
                        ? '支持逐字 YRC 歌词、私人歌单与日推（按需开启）'
                        : '支持逐字 QRC 歌词、QQ / 微信扫码登录与高音质（按需开启）'}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {info?.loggedIn ? (
                    <>
                      <button
                        type="button"
                        className="mp-btn mp-btn-sm"
                        onClick={() => navStore.openModal({ kind: 'qr-login', provider: src })}
                      >
                        重新扫码
                      </button>
                      <button
                        type="button"
                        className="mp-btn mp-btn-sm mp-btn-ghost"
                        onClick={() => {
                          void musicApi.logout(src).then(() => {
                            libraryStore.toast(`已退出 ${sourceLabel(src)}`, 'info')
                            void libraryStore.refreshProviders()
                          })
                        }}
                      >
                        {t('common.logout')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="mp-btn mp-btn-sm"
                      onClick={() => navStore.openModal({ kind: 'qr-login', provider: src })}
                    >
                      {t('common.login')}
                    </button>
                  )}
                  <Switch checked={enabled} onChange={(v) => toggleOnlineSource(src, v)} label={`启用 ${sourceLabel(src)}`} />
                </div>
              </div>
            )
          })}

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">在线流媒体音质</div>
              <div className="mp-setting-desc">优先请求该档位音质，Web 端采用 HTTP Range 边播边缓存</div>
            </div>
            <Dropdown<OnlineQuality>
              value={config.onlineQuality}
              onChange={(q) => void libraryStore.saveConfig({ onlineQuality: q })}
              options={[
                { value: 'standard', label: '标准 (128k)' },
                { value: 'high', label: '高品质 (320k)' },
                { value: 'lossless', label: '无损 (FLAC/SQ)' },
              ]}
            />
          </div>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">跨源智能备选（Smart Fallback）</div>
              <div className="mp-setting-desc">仅当主音源返回 30 秒试听或无版权时，才尝试其他已启用音源补全</div>
            </div>
            <Switch
              checked={config.smartFallback}
              onChange={(v) => void libraryStore.saveConfig({ smartFallback: v })}
              label="跨源智能备选"
            />
          </div>
        </section>

        {/* 2. Local Library Directories & Trash */}
        <section className="mp-settings-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 className="mp-settings-card-title">
              <FolderIcon size={16} />
              {t('settings.local')}
            </h2>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mp-btn mp-btn-sm"
                onClick={() => navStore.openModal({ kind: 'duplicates-trash' })}
              >
                <TrashIcon size={12} />
                回收站与查重
              </button>
              <button
                type="button"
                className="mp-btn mp-btn-sm mp-btn-primary"
                onClick={() => navStore.openModal({ kind: 'folder-browser', onSelect: addRoot })}
              >
                <PlusIcon size={12} />
                添加目录
              </button>
            </div>
          </div>

          {config.roots.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--mp-text-3)' }}>暂无本地音乐目录，点击右上角「添加目录」浏览选择。</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {config.roots.map((dir) => (
                <div
                  key={dir}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 12px',
                    borderRadius: 'var(--mp-r-md)',
                    background: 'var(--mp-bg-base)',
                    border: '1px solid var(--mp-border-1)',
                    fontSize: 12.5,
                  }}
                >
                  <span className="mp-ellipsis">{dir}</span>
                  <button
                    type="button"
                    className="mp-icon-btn"
                    title="移除目录"
                    onClick={() => removeRoot(dir)}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">子目录扫描深度</div>
              <div className="mp-setting-desc">0 表示仅扫描根目录，最大 8 层</div>
            </div>
            <Dropdown
              value={String(config.depth)}
              onChange={(v) => void libraryStore.saveConfig({ depth: Number(v) })}
              options={[0, 1, 2, 3, 4, 6, 8].map((n) => ({ value: String(n), label: `${n} 层` }))}
            />
          </div>
        </section>

        {/* 3. Appearance & Density */}
        <section className="mp-settings-card">
          <h2 className="mp-settings-card-title">
            <SettingsIcon size={16} />
            {t('settings.appearance')}
          </h2>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">列表密度</div>
              <div className="mp-setting-desc">紧凑模式（56px）适合高信息密度，舒适模式（64px）更宽松</div>
            </div>
            <Dropdown
              value={prefs.density}
              onChange={(v) => prefsStore.update({ density: v })}
              options={[
                { value: 'compact', label: '紧凑 (56px)' },
                { value: 'comfortable', label: '舒适 (64px)' },
              ]}
            />
          </div>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">播放舞台圆形黑胶封面与旋转动画</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={prefs.circularCover}
                  onChange={(e) => prefsStore.update({ circularCover: e.target.checked })}
                />
                圆形
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={prefs.vinylRing}
                  onChange={(e) => prefsStore.update({ vinylRing: e.target.checked })}
                />
                黑胶环
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={prefs.coverSpin}
                  onChange={(e) => prefsStore.update({ coverSpin: e.target.checked })}
                />
                旋转
              </label>
            </div>
          </div>
        </section>

        {/* 4. Lyrics & Shell Widgets */}
        <section className="mp-settings-card">
          <h2 className="mp-settings-card-title">{t('settings.lyrics')}</h2>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">会话顶部栏微胶囊歌词</div>
              <div className="mp-setting-desc">在 DSH 对话顶部显示当前歌词与悬停播放控制</div>
            </div>
            <Switch checked={prefs.headerLyrics} onChange={(v) => prefsStore.update({ headerLyrics: v })} />
          </div>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">输入框旁歌词条</div>
              <div className="mp-setting-desc">在聊天输入框附近同步显示当前句歌词</div>
            </div>
            <Switch checked={prefs.composerLyrics} onChange={(v) => prefsStore.update({ composerLyrics: v })} />
          </div>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">输入框播放队列快捷按钮</div>
            </div>
            <Switch
              checked={prefs.composerQueueButton}
              onChange={(v) => prefsStore.update({ composerQueueButton: v })}
            />
          </div>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">逐字卡拉OK高亮 / 翻译 / 音译</div>
            </div>
            <div style={{ display: 'flex', gap: 14, fontSize: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={prefs.wordHighlight}
                  onChange={(e) => prefsStore.update({ wordHighlight: e.target.checked })}
                />
                逐字高亮
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={prefs.showTranslation}
                  onChange={(e) => prefsStore.update({ showTranslation: e.target.checked })}
                />
                翻译
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={prefs.showRomanization}
                  onChange={(e) => prefsStore.update({ showRomanization: e.target.checked })}
                />
                音译
              </label>
            </div>
          </div>
        </section>

        {/* 5. Playback & Resume */}
        <section className="mp-settings-card">
          <h2 className="mp-settings-card-title">{t('settings.playback')}</h2>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">启动时恢复上次队列与进度</div>
            </div>
            <Switch checked={prefs.resumeOnStart} onChange={(v) => prefsStore.update({ resumeOnStart: v })} />
          </div>

          <div className="mp-setting-row">
            <div className="mp-setting-info">
              <div className="mp-setting-label">启动恢复后自动继续播放</div>
              <div className="mp-setting-desc">受浏览器自动播放策略限制，建议关闭以便按需手动播放</div>
            </div>
            <Switch checked={prefs.autoResume} onChange={(v) => prefsStore.update({ autoResume: v })} />
          </div>
        </section>

        {/* 6. Inline Online Cache Manager */}
        <section className="mp-settings-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 className="mp-settings-card-title">{t('settings.cache')}</h2>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mp-btn mp-btn-sm"
                onClick={() => setShowCacheList((v) => !v)}
              >
                {showCacheList ? '收起清单' : `查看已缓存 (${cache.files})`}
              </button>
              <button
                type="button"
                className="mp-btn mp-btn-sm mp-btn-danger"
                disabled={cache.files === 0}
                onClick={() => {
                  void musicApi.clearCache().then(() => {
                    setCacheItems([])
                    libraryStore.toast('已清空在线音频缓存', 'success')
                    void libraryStore.refreshProviders()
                  })
                }}
              >
                清空缓存
              </button>
            </div>
          </div>

          <div style={{ fontSize: 12.5, color: 'var(--mp-text-2)' }}>
            已占用 <strong>{formatBytes(cache.bytes)}</strong> / {formatBytes(cache.maxBytes)}（共 {cache.files} 首）
          </div>

          {showCacheList ? (
            <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {cacheItems.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--mp-text-3)' }}>暂无缓存文件</div>
              ) : (
                cacheItems.map((it) => (
                  <div
                    key={it.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 10px',
                      borderRadius: 'var(--mp-r-sm)',
                      background: 'var(--mp-bg-base)',
                      fontSize: 12,
                    }}
                  >
                    <span className="mp-ellipsis">
                      [{sourceLabel(it.provider)}] {it.title} — {it.artist || '未知'}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span className="mp-num" style={{ color: 'var(--mp-text-3)' }}>
                        {formatBytes(it.size)}
                      </span>
                      <button
                        type="button"
                        className="mp-icon-btn"
                        style={{ width: 24, height: 24 }}
                        onClick={() => {
                          void musicApi.removeCacheSong(it.provider, it.id).then(() => {
                            setCacheItems((prev) => prev.filter((x) => x.key !== it.key))
                            void libraryStore.refreshProviders()
                          })
                        }}
                      >
                        <TrashIcon size={12} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  )
}
