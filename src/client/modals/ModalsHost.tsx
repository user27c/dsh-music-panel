/**
 * Unified Modals Host:
 * - TagEditorModal (2-column metadata & cover editor + online 4-source matcher)
 * - OnlineLyricModal (search, preview & embed lyrics for local files)
 * - QrLoginModal (KuGou / NetEase / QQ [QQ & WeChat] QR login + polling)
 * - FolderBrowserModal (Host directory browser)
 * - DuplicatesTrashModal (local duplicate comparison + trash restore/empty)
 * - OnboardingModal (3-step Sonic Space guide)
 * - CreatePlaylistModal (new hybrid playlist)
 */

import { useEffect, useMemo, useState } from 'react'
import type {
  EditableTags,
  OnlineMatchCandidate,
  OnlineProvider,
  TrashItem,
  UnifiedTrack,
} from '../../shared/types.ts'
import { formatBytes } from '../../shared/track.ts'
import { musicApi } from '../api/music-client.ts'
import { audioEngine } from '../engine/audio-engine.ts'
import { sourceLabel, t } from '../i18n.ts'
import { libraryStore, lyricStore, navStore, prefsStore, useStore } from '../store/stores.ts'
import { CloseIcon, FolderIcon, SearchIcon, SparklesIcon, TrashIcon } from '../components/ui/Icons.tsx'
import { CoverArt } from '../components/ui/Primitives.tsx'

function ModalShell({
  title,
  wide = false,
  onClose,
  footer,
  children,
}: {
  title: string
  wide?: boolean
  onClose: () => void
  footer?: React.ReactNode
  children: React.ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="mp-modal-backdrop" onClick={onClose}>
      <div
        className={`mp-modal ${wide ? 'is-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mp-modal-head">
          <h3 className="mp-modal-title">{title}</h3>
          <button type="button" className="mp-icon-btn" onClick={onClose} title={t('common.close')}>
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="mp-modal-body mp-scroll">{children}</div>
        {footer ? <div className="mp-modal-foot">{footer}</div> : null}
      </div>
    </div>
  )
}

function TagEditorModal({ track, onClose }: { track: UnifiedTrack; onClose: () => void }) {
  const absPath = track.absPath || track.path
  const [tags, setTags] = useState<EditableTags>({
    title: track.title,
    artist: track.artist,
    album: track.album,
    year: String(track.year || ''),
    track: '',
    disc: '',
    genre: '',
    albumArtist: '',
    composer: '',
    lyricist: '',
    comment: '',
    lyrics: '',
  })
  const [canWrite, setCanWrite] = useState(true)
  const [coverUrl, setCoverUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const [matching, setMatching] = useState(false)
  const [candidates, setCandidates] = useState<OnlineMatchCandidate[]>([])

  useEffect(() => {
    let cancelled = false
    void musicApi
      .getTags(absPath)
      .then((res) => {
        if (cancelled) return
        setTags(res.tags)
        setCanWrite(res.canWrite)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [absPath])

  const runOnlineMatch = async () => {
    setMatching(true)
    try {
      const res = await musicApi.onlineTagMatch({
        title: tags.title,
        artist: tags.artist,
        album: tags.album,
        durationSec: track.durationSec,
      })
      setCandidates(res.candidates || [])
    } catch (err) {
      libraryStore.toast(err instanceof Error ? err.message : '在线匹配失败', 'error')
    } finally {
      setMatching(false)
    }
  }

  const applyCandidate = (c: OnlineMatchCandidate) => {
    setTags((prev) => ({
      ...prev,
      title: c.title || prev.title,
      artist: c.artist || prev.artist,
      album: c.album || prev.album,
      year: c.year || prev.year,
      track: c.track || prev.track,
      disc: c.disc || prev.disc,
      genre: c.genre || prev.genre,
    }))
    if (c.coverUrl) setCoverUrl(c.coverUrl)
  }

  const save = async () => {
    setSaving(true)
    try {
      const res = await musicApi.saveTags(absPath, { ...tags, ...(coverUrl ? { coverUrl } : {}) })
      if (res.track) {
        audioEngine.patchTrackInQueue(track.key, res.track)
      }
      libraryStore.bumpCoverVersion()
      await libraryStore.refreshLocal(false)
      libraryStore.toast('已保存音频标签与封面', 'success')
      onClose()
    } catch (err) {
      libraryStore.toast(err instanceof Error ? err.message : '保存失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalShell
      title={t('player.editTags')}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="mp-btn" disabled={matching} onClick={() => void runOnlineMatch()}>
            <SearchIcon size={13} />
            {matching ? '匹配中…' : '在线自动匹配元数据'}
          </button>
          <button type="button" className="mp-btn mp-btn-ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            disabled={saving || !canWrite}
            onClick={() => void save()}
          >
            {saving ? '保存中…' : t('common.save')}
          </button>
        </>
      }
    >
      {!canWrite ? (
        <div style={{ marginBottom: 12, fontSize: 12.5, color: 'var(--mp-warn)' }}>
          当前格式暂不支持直接写入标签（仅 MP3 / FLAC 支持内嵌写入）。
        </div>
      ) : null}

      <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: 18 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <CoverArt track={track} url={coverUrl || undefined} size={140} radius={12} />
          <input
            className="mp-input"
            placeholder="封面图片 URL"
            value={coverUrl}
            onChange={(e) => setCoverUrl(e.target.value)}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          {(
            [
              ['title', '歌名'],
              ['artist', '歌手'],
              ['album', '专辑'],
              ['year', '年份'],
              ['genre', '流派'],
              ['albumArtist', '专辑歌手'],
              ['track', '音轨号'],
              ['disc', '碟号'],
              ['composer', '作曲'],
              ['lyricist', '作词'],
            ] as Array<[keyof EditableTags, string]>
          ).map(([field, label]) => (
            <label key={field} className="mp-field">
              <span className="mp-field-label">{label}</span>
              <input
                className="mp-input"
                value={tags[field]}
                onChange={(e) => setTags((prev) => ({ ...prev, [field]: e.target.value }))}
              />
            </label>
          ))}
        </div>
      </div>

      {candidates.length > 0 ? (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>在线匹配候选（点击填入表单）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 180, overflowY: 'auto' }}>
            {candidates.slice(0, 8).map((c) => (
              <button
                key={`${c.source}-${c.id}`}
                type="button"
                className="mp-dropdown-item"
                style={{ border: '1px solid var(--mp-border-1)' }}
                onClick={() => applyCandidate(c)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <CoverArt url={c.coverUrl} size={34} />
                  <div style={{ minWidth: 0 }}>
                    <div className="mp-ellipsis" style={{ fontWeight: 600, color: 'var(--mp-text-1)' }}>
                      {c.title} — {c.artist}
                    </div>
                    <div className="mp-ellipsis" style={{ fontSize: 11.5, color: 'var(--mp-text-3)' }}>
                      {c.album} {c.year ? `(${c.year})` : ''} · {c.source}
                    </div>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </ModalShell>
  )
}

function OnlineLyricModal({ track, onClose }: { track: UnifiedTrack; onClose: () => void }) {
  const [query, setQuery] = useState(`${track.title} ${track.artist}`.trim())
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [items, setItems] = useState<
    Array<{ source: string; id: string; title: string; artist: string; album?: string; accesskey?: string }>
  >([])
  const [previewLrc, setPreviewLrc] = useState('')

  const search = async () => {
    setLoading(true)
    try {
      const res = await musicApi.searchOnlineLyrics(query, track.title, track.artist)
      setItems(res.candidates || [])
    } catch (err) {
      libraryStore.toast(err instanceof Error ? err.message : '搜索歌词失败', 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void search()
  }, [])

  const preview = async (item: (typeof items)[number]) => {
    try {
      const res = await musicApi.fetchOnlineLyric(item.source, item.id, item.accesskey)
      setPreviewLrc(res.lrc || '')
    } catch (err) {
      libraryStore.toast(err instanceof Error ? err.message : '拉取歌词失败', 'error')
    }
  }

  const save = async () => {
    if (!previewLrc.trim()) return
    setSaving(true)
    try {
      await musicApi.saveLocalLyric(track.absPath || track.path, previewLrc)
      lyricStore.invalidate(track.key)
      await lyricStore.loadForTrack(track, true)
      libraryStore.toast('歌词已写入本地音频文件', 'success')
      onClose()
    } catch (err) {
      libraryStore.toast(err instanceof Error ? err.message : '写入歌词失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <ModalShell
      title="在线匹配歌词"
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="mp-btn mp-btn-ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            disabled={saving || !previewLrc.trim()}
            onClick={() => void save()}
          >
            {saving ? '写入中…' : '写入到歌曲文件'}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <input
          className="mp-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void search()
          }}
        />
        <button type="button" className="mp-btn mp-btn-primary" disabled={loading} onClick={() => void search()}>
          搜索
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 320, overflowY: 'auto' }}>
          {items.map((it) => (
            <button
              key={`${it.source}-${it.id}`}
              type="button"
              className="mp-dropdown-item"
              style={{ border: '1px solid var(--mp-border-1)' }}
              onClick={() => void preview(it)}
            >
              <div style={{ minWidth: 0 }}>
                <div className="mp-ellipsis" style={{ fontWeight: 600, color: 'var(--mp-text-1)' }}>
                  {it.title}
                </div>
                <div className="mp-ellipsis" style={{ fontSize: 11.5, color: 'var(--mp-text-3)' }}>
                  {it.artist} · {it.source}
                </div>
              </div>
            </button>
          ))}
        </div>
        <textarea
          className="mp-textarea"
          style={{ height: 320, fontFamily: 'monospace', fontSize: 12 }}
          placeholder="点击左侧候选预览或直接编辑 LRC 歌词…"
          value={previewLrc}
          onChange={(e) => setPreviewLrc(e.target.value)}
        />
      </div>
    </ModalShell>
  )
}

function QrLoginModal({ provider, onClose }: { provider: OnlineProvider; onClose: () => void }) {
  const [method, setMethod] = useState<'qr' | 'wx'>('qr')
  const [qrSvg, setQrSvg] = useState('')
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [status, setStatus] = useState('正在生成二维码…')
  const [token, setToken] = useState('')

  useEffect(() => {
    let cancelled = false
    setQrSvg('')
    setQrDataUrl('')
    setToken('')
    setStatus('正在生成二维码…')
    void musicApi
      .loginStart(provider, method)
      .then((res) => {
        if (cancelled) return
        setToken(res.token)
        setQrSvg(res.qrSvg || '')
        setQrDataUrl(res.qrDataUrl || '')
        setStatus(`请使用 ${sourceLabel(provider)}${method === 'wx' ? ' / 微信' : ''} 手机 App 扫码登录`)
      })
      .catch((err) => {
        if (!cancelled) setStatus(`获取二维码失败：${err instanceof Error ? err.message : String(err)}`)
      })
    return () => {
      cancelled = true
    }
  }, [provider, method])

  useEffect(() => {
    if (!token) return
    let stopped = false
    const timer = setInterval(() => {
      void musicApi
        .loginStatus(provider, token, method)
        .then((res) => {
          if (stopped) return
          if (res.status === 'scanned') setStatus('已扫码，请在手机上点击确认…')
          else if (res.status === 'confirmed') {
            stopped = true
            clearInterval(timer)
            libraryStore.toast(`${sourceLabel(provider)} 登录成功！`, 'success')
            void libraryStore.onProviderAuthenticated(provider)
            onClose()
          } else if (res.status === 'expired') {
            stopped = true
            clearInterval(timer)
            setStatus('二维码已过期，请关闭重试')
          }
        })
        .catch(() => {})
    }, 2000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [provider, token, method, onClose])

  return (
    <ModalShell title={`${sourceLabel(provider)} 扫码登录`} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, padding: '8px 0' }}>
        {provider === 'qq' ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`mp-chip ${method === 'qr' ? 'is-active' : ''}`}
              onClick={() => setMethod('qr')}
            >
              QQ 扫码
            </button>
            <button
              type="button"
              className={`mp-chip ${method === 'wx' ? 'is-active' : ''}`}
              onClick={() => setMethod('wx')}
            >
              微信扫码
            </button>
          </div>
        ) : null}

        <div
          style={{
            width: 210,
            height: 210,
            borderRadius: 14,
            background: '#fff',
            padding: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {qrDataUrl ? (
            <img src={qrDataUrl} alt="Login QR" style={{ width: '100%', height: '100%' }} />
          ) : qrSvg ? (
            <div style={{ width: '100%', height: '100%' }} dangerouslySetInnerHTML={{ __html: qrSvg }} />
          ) : (
            <span style={{ color: '#444', fontSize: 12 }}>加载中…</span>
          )}
        </div>
        <div style={{ fontSize: 13, color: 'var(--mp-text-2)', textAlign: 'center' }}>{status}</div>
      </div>
    </ModalShell>
  )
}

function FolderBrowserModal({
  onSelect,
  onClose,
}: {
  onSelect: (dir: string) => void
  onClose: () => void
}) {
  const [dir, setDir] = useState('')
  const [parent, setParent] = useState<string | null>(null)
  const [entries, setEntries] = useState<Array<{ name: string; path: string }>>([])

  const browse = async (target?: string) => {
    try {
      const res = await musicApi.browse(target)
      setDir(res.dir)
      setParent(res.parent)
      setEntries(res.entries || [])
    } catch (err) {
      libraryStore.toast(err instanceof Error ? err.message : '读取目录失败', 'error')
    }
  }

  useEffect(() => {
    void browse()
  }, [])

  return (
    <ModalShell
      title="选择本地音乐文件夹"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="mp-btn mp-btn-ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="mp-btn mp-btn-primary"
            disabled={!dir}
            onClick={() => {
              onSelect(dir)
              onClose()
            }}
          >
            添加当前目录
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <input
          className="mp-input"
          value={dir}
          onChange={(e) => setDir(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void browse(dir)
          }}
        />
        {parent ? (
          <button type="button" className="mp-btn mp-btn-sm" onClick={() => void browse(parent)}>
            上级
          </button>
        ) : null}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 320, overflowY: 'auto' }}>
        {entries.map((e) => (
          <button
            key={e.path}
            type="button"
            className="mp-dropdown-item"
            onClick={() => void browse(e.path)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <FolderIcon size={14} />
              {e.name}
            </span>
          </button>
        ))}
      </div>
    </ModalShell>
  )
}

function DuplicatesTrashModal({ onClose }: { onClose: () => void }) {
  const { localTracks } = useStore(libraryStore)
  const [tab, setTab] = useState<'duplicates' | 'trash'>('duplicates')
  const [trash, setTrash] = useState<TrashItem[]>([])

  const loadTrash = async () => {
    try {
      const res = await musicApi.listTrash()
      setTrash(res.items || [])
    } catch {
      setTrash([])
    }
  }

  useEffect(() => {
    void loadTrash()
  }, [])

  const dupGroups = useMemo(() => {
    const map = new Map<string, UnifiedTrack[]>()
    for (const tr of localTracks) {
      const sig = `${tr.title.trim().toLowerCase()}|${tr.artist.trim().toLowerCase()}`
      if (!sig || sig === '|') continue
      const arr = map.get(sig)
      if (arr) arr.push(tr)
      else map.set(sig, [tr])
    }
    return [...map.values()].filter((g) => g.length > 1)
  }, [localTracks])

  return (
    <ModalShell title="重复曲目与本地回收站" wide onClose={onClose}>
      <div className="mp-toolbar">
        <button
          type="button"
          className={`mp-chip ${tab === 'duplicates' ? 'is-active' : ''}`}
          onClick={() => setTab('duplicates')}
        >
          疑似重复 ({dupGroups.length} 组)
        </button>
        <button
          type="button"
          className={`mp-chip ${tab === 'trash' ? 'is-active' : ''}`}
          onClick={() => setTab('trash')}
        >
          回收站 ({trash.length})
        </button>
        {tab === 'trash' && trash.length > 0 ? (
          <button
            type="button"
            className="mp-btn mp-btn-sm mp-btn-danger"
            style={{ marginLeft: 'auto' }}
            onClick={() => {
              void musicApi.emptyTrash().then(() => {
                setTrash([])
                libraryStore.toast('已清空本地回收站', 'info')
              })
            }}
          >
            <TrashIcon size={12} />
            彻底清空回收站
          </button>
        ) : null}
      </div>

      {tab === 'duplicates' ? (
        dupGroups.length === 0 ? (
          <div className="mp-empty">未检测到重复的本地歌曲</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {dupGroups.map((grp, idx) => (
              <div
                key={idx}
                style={{
                  padding: 12,
                  borderRadius: 'var(--mp-r-md)',
                  border: '1px solid var(--mp-border-1)',
                  background: 'var(--mp-bg-base)',
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                  {grp[0]!.title} — {grp[0]!.artist || '未知歌手'}
                </div>
                {grp.map((tr) => (
                  <div
                    key={tr.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '4px 0',
                      fontSize: 12,
                    }}
                  >
                    <span className="mp-ellipsis">
                      [{(tr.ext || '').toUpperCase()}] {formatBytes(tr.size || 0)} · {tr.absPath}
                    </span>
                    <button
                      type="button"
                      className="mp-btn mp-btn-sm mp-btn-danger"
                      onClick={() => {
                        void musicApi.removeLocalTracks([tr.absPath || tr.path]).then(() => {
                          libraryStore.toast('已移至回收站', 'info')
                          void libraryStore.refreshLocal(false)
                          void loadTrash()
                        })
                      }}
                    >
                      移至回收站
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )
      ) : trash.length === 0 ? (
        <div className="mp-empty">回收站为空</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {trash.map((item) => (
            <div
              key={item.name}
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
              <div style={{ minWidth: 0 }}>
                <div className="mp-ellipsis" style={{ fontWeight: 500 }}>
                  {item.originalName}
                </div>
                <div className="mp-ellipsis" style={{ fontSize: 11.5, color: 'var(--mp-text-3)' }}>
                  {formatBytes(item.size)} · 原路径：{item.originalPath || '未知'}
                </div>
              </div>
              <button
                type="button"
                className="mp-btn mp-btn-sm mp-btn-primary"
                onClick={() => {
                  void musicApi.restoreTrash(item.name).then(() => {
                    libraryStore.toast(`已恢复「${item.originalName}」`, 'success')
                    void loadTrash()
                    void libraryStore.refreshLocal(true)
                  })
                }}
              >
                恢复
              </button>
            </div>
          ))}
        </div>
      )}
    </ModalShell>
  )
}

function CreatePlaylistModal({
  seedTracks = [],
  onClose,
}: {
  seedTracks?: UnifiedTrack[]
  onClose: () => void
}) {
  const [name, setName] = useState('')
  const submit = async () => {
    const clean = name.trim()
    if (!clean) return
    const pl = await libraryStore.createUserPlaylist(clean, seedTracks)
    if (pl) {
      navStore.navigate({ view: 'user-playlist', id: pl.id })
      onClose()
    }
  }
  return (
    <ModalShell
      title={t('nav.newPlaylist')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="mp-btn mp-btn-ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="mp-btn mp-btn-primary" disabled={!name.trim()} onClick={() => void submit()}>
            创建
          </button>
        </>
      }
    >
      <label className="mp-field">
        <span className="mp-field-label">歌单名称（支持同时收藏本地与在线曲目）</span>
        <input
          className="mp-input"
          placeholder="例如：深夜写代码 · Lo-Fi"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit()
          }}
          autoFocus
        />
      </label>
      {seedTracks.length > 0 ? (
        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--mp-text-3)' }}>
          创建后将自动加入已选的 {seedTracks.length} 首曲目。
        </div>
      ) : null}
    </ModalShell>
  )
}

function OnboardingModal({ onClose }: { onClose: () => void }) {
  const finish = () => {
    prefsStore.update({ onboardingDone: true })
    onClose()
  }
  return (
    <ModalShell
      title="欢迎来到 DSH Sonic Space v2"
      onClose={finish}
      footer={
        <button type="button" className="mp-btn mp-btn-primary" onClick={finish}>
          <SparklesIcon size={14} />
          开始听歌
        </button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13, lineHeight: 1.6 }}>
        <div>
          <strong>1. 本地与在线无缝融合</strong>
          <div style={{ color: 'var(--mp-text-2)' }}>
            默认开启酷狗音乐 + 本地音乐，统一 1–3 颗红心分级、混合歌单与跨源听歌统计；可在设置中随时按需开启网易云或 QQ 音乐。
          </div>
        </div>
        <div>
          <strong>2. 沉浸式逐字卡拉OK舞台与专注工具</strong>
          <div style={{ color: 'var(--mp-text-2)' }}>
            点击底部悬浮播放栏打开全屏舞台，支持双栏 / 纯歌词 / 沉浸模式、逐字 KRC/QRC/YRC 高亮、一键 25% 专注低音与定时淡出。
          </div>
        </div>
        <div>
          <strong>3. 真正可靠的 AI 伴听控制</strong>
          <div style={{ color: 'var(--mp-text-2)' }}>
            在 DSH 聊天中直接说「放首适合写代码的轻音乐」或「帮我整理一个深夜歌单」，即使未切换到音乐页也能通过 SSE 实时执行。
          </div>
        </div>
      </div>
    </ModalShell>
  )
}

export function ModalsHost() {
  const { modal } = useStore(navStore)
  const close = () => navStore.openModal(null)
  if (!modal) return null

  switch (modal.kind) {
    case 'tag-editor':
      return <TagEditorModal track={modal.track} onClose={close} />
    case 'online-lyrics':
      return <OnlineLyricModal track={modal.track} onClose={close} />
    case 'qr-login':
      return <QrLoginModal provider={modal.provider} onClose={close} />
    case 'folder-browser':
      return <FolderBrowserModal onSelect={modal.onSelect} onClose={close} />
    case 'duplicates-trash':
      return <DuplicatesTrashModal onClose={close} />
    case 'create-playlist':
      return <CreatePlaylistModal seedTracks={modal.seedTracks} onClose={close} />
    case 'onboarding':
      return <OnboardingModal onClose={close} />
    default:
      return null
  }
}
