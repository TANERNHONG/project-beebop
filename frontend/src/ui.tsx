import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function Panel({ label, tools, children, className = '' }: {
  label: string
  tools?: ReactNode
  children: ReactNode
  className?: string
}) {
  return <section className={`panel ${className}`}>
    <div className="panel-heading"><h2 className="tag">{label}</h2>{tools && <div className="panel-tools">{tools}</div>}</div>
    {children}
  </section>
}

export function Pill({ children, tone = 'muted' }: { children: ReactNode; tone?: 'red' | 'blue' | 'green' | 'amber' | 'muted' }) {
  return <span className={`pill ${tone}`}>{children}</span>
}

export function PageHeader({ kicker, title, children }: { kicker: string; title: string; children?: ReactNode }) {
  return <div className="page-header">
    <div><p className="kicker">{kicker}</p><h1>{title}</h1></div>
    {children && <div className="page-actions">{children}</div>}
  </div>
}

/** Marks content that could not be fetched for this offline build, so it is easy to find and replace later. */
export function Placeholder({ children }: { children: ReactNode }) {
  return <span className="placeholder" data-placeholder>{children}</span>
}

/** An ⓘ button that opens a short explanation on click, tap or Enter and closes with Esc. */
export function Info({ topic, children }: { topic: string; children: ReactNode }) {
  const id = useId().replaceAll(':', '')
  return <>
    <button type="button" className="info" popoverTarget={`tip-${id}`} aria-label={`About ${topic}`}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 7.2v4.3M8 4.7v.1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    </button>
    <span id={`tip-${id}`} className="tip" popover="auto">{children}</span>
  </>
}

if (typeof document !== 'undefined') {
  // Place each popover beside its ⓘ button, inside the viewport. Toggle events don't bubble, so listen in capture.
  document.addEventListener('toggle', event => {
    const tip = event.target
    if (!(tip instanceof HTMLElement) || !tip.matches('.tip[popover]') || (event as ToggleEvent).newState !== 'open') return
    const button = document.querySelector(`[popovertarget="${tip.id}"]`)
    if (!button) return
    const anchor = button.getBoundingClientRect()
    const size = tip.getBoundingClientRect()
    const gap = 8
    tip.style.left = `${Math.min(Math.max(gap, anchor.left + anchor.width / 2 - size.width / 2), innerWidth - size.width - gap)}px`
    tip.style.top = `${anchor.bottom + gap + size.height <= innerHeight ? anchor.bottom + gap : Math.max(gap, anchor.top - gap - size.height)}px`
  }, true)
  document.addEventListener('scroll', () => {
    document.querySelectorAll<HTMLElement>('.tip:popover-open').forEach(tip => tip.hidePopover())
  }, { capture: true, passive: true })
}

export type ThemeChoice = 'system' | 'light' | 'dark'
const themeKey = 'beebop-theme'
const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null

function storedTheme(): ThemeChoice {
  try {
    const value = localStorage.getItem(themeKey)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

function resolve(choice: ThemeChoice) {
  return choice === 'system' ? darkQuery?.matches ? 'dark' : 'light' : choice
}

/** Applies the saved theme to <html> before React renders, so the first paint uses the right colours. */
export function applyStoredTheme() {
  document.documentElement.dataset.theme = resolve(storedTheme())
}

export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(storedTheme)
  const [resolved, setResolved] = useState(() => resolve(choice))
  useEffect(() => {
    const apply = () => {
      const next = resolve(choice)
      document.documentElement.dataset.theme = next
      setResolved(next)
      window.dispatchEvent(new CustomEvent('beebop-theme', { detail: next }))
    }
    apply()
    darkQuery?.addEventListener('change', apply)
    return () => darkQuery?.removeEventListener('change', apply)
  }, [choice])
  function choose(next: ThemeChoice) {
    try { localStorage.setItem(themeKey, next) } catch { /* The choice still applies to this tab. */ }
    setChoice(next)
  }
  return { choice, resolved, choose }
}

/** Follows the resolved theme for components that draw with JavaScript, such as the waveform. */
export function useResolvedTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? 'light')
  useEffect(() => {
    const change = (event: Event) => setTheme((event as CustomEvent<string>).detail)
    window.addEventListener('beebop-theme', change)
    return () => window.removeEventListener('beebop-theme', change)
  }, [])
  return theme
}

export function cssColor(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return <dialog ref={dialog} className="dialog" onCancel={onClose} aria-label={title}>
    <div className="dialog-head"><h2>{title}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X size={19} /></button></div>
    {children}
  </dialog>
}
