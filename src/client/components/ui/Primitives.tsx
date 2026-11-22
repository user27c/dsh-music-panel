/**
 * Reusable Atomic UI Primitives: Custom Dropdown, Switch, CoverArt, SourceBadge,
 * 3-Heart Rating, EmptyState, ToastHost, Equalizer.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { LikeLevel, TrackSource, UnifiedTrack } from '../../../shared/types.ts'
import { localCoverUrl, onlineCoverProxyUrl } from '../../api/music-client.ts'
import { sourceLabel } from '../../i18n.ts'
import { libraryStore, useStore } from '../../store/stores.ts'
import { CheckIcon, ChevronDownIcon, HeartIcon, MusicNoteIcon } from './Icons.tsx'

export function Dropdown<T extends string>({
  value,
  options,
  onChange,
  align = 'right',
  prefix,
}: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (val: T) => void
  align?: 'left' | 'right'
  prefix?: string
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const current = options.find((o) => o.value === value)

  return (
    <div className="mp-dropdown" ref={ref}>
      <button
        type="button"
        className="mp-dropdown-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span>
          {prefix ? `${prefix}: ` : ''}
          {current?.label ?? value}
        </span>
        <ChevronDownIcon size={13} />
      </button>
      {open ? (
        <div className={`mp-dropdown-menu ${align === 'left' ? 'is-left' : ''}`} role="listbox">
          {options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={opt.value === value}
              className={`mp-dropdown-item ${opt.value === value ? 'is-selected' : ''}`}
              onClick={() => {
                onChange(opt.value)
                setOpen(false)
              }}
            >
              <span>{opt.label}</span>
              {opt.value === value ? <CheckIcon size={13} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`mp-switch ${checked ? 'is-on' : ''}`}
      onClick={() => onChange(!checked)}
    />
  )
}

export function CoverArt({
  track,
  url,
  size = 40,
  fill = false,
  radius,
  className = '',
}: {
  track?: UnifiedTrack | null
  url?: string
  size?: number
  fill?: boolean
  radius?: number | string
  className?: string
}) {
  const { coverVersion } = useStore(libraryStore)
  const [viaProxy, setViaProxy] = useState(false)
  const [failed, setFailed] = useState(false)

  const rawOnline = url || track?.coverUrl || ''
  const srcKey = `${rawOnline}|${track?.absPath ?? ''}|${coverVersion}`

  useEffect(() => {
    setViaProxy(false)
    setFailed(false)
  }, [srcKey])

  let src = ''
  if (!failed) {
    if (rawOnline) {
      src = viaProxy ? onlineCoverProxyUrl(rawOnline) : rawOnline
    } else if (track?.source === 'local' && track.hasCover && (track.absPath || track.path)) {
      src = localCoverUrl(track.absPath || track.path, coverVersion)
    }
  }

  return (
    <div
      className={`mp-cover ${className}`}
      style={{
        width: fill ? '100%' : size,
        height: fill ? '100%' : size,
        ...(radius !== undefined ? { borderRadius: radius } : {}),
      }}
    >
      {src ? (
        <img
          src={src}
          alt={track?.title ?? ''}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => {
            if (rawOnline && !viaProxy) setViaProxy(true)
            else setFailed(true)
          }}
        />
      ) : (
        <MusicNoteIcon size={Math.max(14, Math.round(size * 0.42))} />
      )}
    </div>
  )
}

export function SourceBadge({ source }: { source: TrackSource }) {
  return <span className={`mp-badge mp-badge-${source}`}>{sourceLabel(source)}</span>
}

export function QualityBadge({ track }: { track: UnifiedTrack }) {
  const codec = (track.quality?.codec || track.ext || '').toUpperCase().replace(/^\./, '')
  const br = track.quality?.bitrate || 0
  if (codec === 'FLAC' || codec === 'WAV' || codec === 'ALAC' || codec === 'APE' || br >= 800) {
    return <span className="mp-badge mp-badge-hires">{codec || 'SQ'}</span>
  }
  if (track.cached) {
    return <span className="mp-badge">已缓存</span>
  }
  return null
}

export function HeartRating({
  level,
  onCycle,
  onSet,
  compact = false,
}: {
  level: LikeLevel
  onCycle: () => void
  onSet?: (lv: LikeLevel) => void
  compact?: boolean
}) {
  const title =
    level === 0
      ? '点亮 1 颗红心'
      : level === 1
        ? '1 心喜欢（点击升至 2 心）'
        : level === 2
          ? '2 心很喜欢（点击升至 3 心）'
          : '3 心挚爱（点击取消）'

  if (!compact && onSet) {
    return (
      <div
        className={`mp-heart-btn ${level > 0 ? 'is-liked' : ''}`}
        title={title}
        onClick={(e) => {
          e.stopPropagation()
          onCycle()
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onCycle()
          }
        }}
      >
        {level === 0 ? (
          <HeartIcon size={14} filled={false} />
        ) : (
          Array.from({ length: level }).map((_, i) => <HeartIcon key={i} size={13} filled />)
        )}
      </div>
    )
  }

  return (
    <button
      type="button"
      className={`mp-heart-btn ${level > 0 ? 'is-liked' : ''}`}
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation()
        onCycle()
      }}
    >
      {level === 0 ? (
        <HeartIcon size={14} filled={false} />
      ) : (
        Array.from({ length: level }).map((_, i) => <HeartIcon key={i} size={12} filled />)
      )}
    </button>
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="mp-empty">
      {icon ?? <MusicNoteIcon size={34} />}
      <div className="mp-empty-title">{title}</div>
      {description ? <div className="mp-empty-desc">{description}</div> : null}
      {action ? <div style={{ marginTop: 6 }}>{action}</div> : null}
    </div>
  )
}

export function Equalizer({ paused = false }: { paused?: boolean }) {
  return (
    <span className="mp-eq" aria-hidden="true">
      <span className="mp-eq-bar" style={paused ? { animation: 'none', height: 6 } : undefined} />
      <span className="mp-eq-bar" style={paused ? { animation: 'none', height: 10 } : undefined} />
      <span className="mp-eq-bar" style={paused ? { animation: 'none', height: 5 } : undefined} />
    </span>
  )
}

export function ToastHost() {
  const { toasts } = useStore(libraryStore)
  if (!toasts.length) return null
  return (
    <div className="mp-toast-host" aria-live="polite">
      {toasts.map((item) => (
        <div key={item.id} className={`mp-toast is-${item.tone}`}>
          <span>{item.message}</span>
        </div>
      ))}
    </div>
  )
}
