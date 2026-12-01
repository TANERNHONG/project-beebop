import { useEffect, useRef, useState } from 'react'
import { House, Menu, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Search, Upload, X } from 'lucide-react'
import { AuditLog, Evaluation, Training } from './Auxiliary'
import { demo, download, identity, request, setToken } from './client'
import { Home, features, type Page } from './Home'
import Recordings from './Recordings'
import { Review, ReviewEmpty } from './Review'
import { SettingsMenu, SettingsPage } from './Settings'
import { fmtTime, type AuditEvent, type Edit, type Profile, type Recording, type RecordingSummary } from './types'
import { Pill, useTheme } from './ui'

const homeItem = { id: 'home', label: 'Home', icon: House } as const
type Location = { page: Page; detail?: string }

function route(): Location {
  const [requested, detail] = window.location.hash.slice(1).split('/')
  const page = features.find(item => item.id === requested)?.id ?? 'home'
  return { page, detail }
}

/** The brand mark: a brass-rimmed porthole with a waveform behind the glass. */
function Porthole() {
  const bolts = [0, 60, 120, 180, 240, 300].map(angle => [18 + 15.2 * Math.cos(angle * Math.PI / 180), 18 + 15.2 * Math.sin(angle * Math.PI / 180)])
  return <svg className="brand-icon" viewBox="0 0 36 36" width="38" height="38" aria-hidden="true">
    <circle cx="18" cy="18" r="17.5" fill="#b8892e" />
    <path d="M18 .5a17.5 17.5 0 0 1 17.5 17.5H.5A17.5 17.5 0 0 1 18 .5Z" fill="#d9ab4b" />
    {bolts.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.15" fill="#f4dc98" />)}
    <circle cx="18" cy="18" r="12.4" fill="#7a5a1c" />
    <circle cx="18" cy="18" r="11.2" fill="#123a5c" />
    <path d="M18 6.8a11.2 11.2 0 0 0-11.2 11.2h22.4A11.2 11.2 0 0 0 18 6.8Z" fill="#1b4c74" />
    <g stroke="#eef6fb" strokeWidth="2" strokeLinecap="round">
      <path d="M12 16v4M15 13v10M18 11v14M21 14v8M24 16.5v3" />
    </g>
    <path d="M10.5 13.5a8.5 8.5 0 0 1 5-5" stroke="#ffffff70" strokeWidth="1.4" fill="none" strokeLinecap="round" />
  </svg>
}

function Brand() {
  return <span className="brand"><Porthole /><strong className="brand-copy">Beebop</strong></span>
}

const compactLayout = window.matchMedia('(max-width: 760px)')

function usePanelVisibility(panel: 'navigation' | 'review') {
  const key = `beebop-panel-${panel}`
  const [open, setOpen] = useState(() => {
    try { return window.localStorage.getItem(key) !== 'closed' } catch { return true }
  })
  function choose(value: boolean) {
    try { window.localStorage.setItem(key, value ? 'open' : 'closed') } catch { /* Keep the choice for this tab. */ }
    setOpen(value)
  }
  return [open, choose] as const
}

export function App() {
  const [profile, setProfile] = useState<Profile | null>(demo ? { name: 'Sample reviewer', roles: ['admin'], guideline_version: '1.2' } : null)
  const [signingIn, setSigningIn] = useState(!demo && !!identity)
  const [location, setLocation] = useState<Location>(route)
  const [library, setLibrary] = useState<RecordingSummary[]>([])
  const [libraryMatches, setLibraryMatches] = useState<RecordingSummary[] | null>(null)
  const [row, setRow] = useState<Recording | null>(null)
  const [loading, setLoading] = useState(true)
  const [recordingQuery, setRecordingQuery] = useState('')
  const [reviewQuery, setReviewQuery] = useState('')
  const [sidebarQuery, setSidebarQuery] = useState('')
  const [showMobileNav, setShowMobileNav] = useState(false)
  const [isCompact, setCompact] = useState(compactLayout.matches)
  const [navigationOpen, setNavigationOpen] = usePanelVisibility('navigation')
  const [inspectorOpen, setInspectorOpen] = usePanelVisibility('review')
  const [report, setReport] = useState<unknown>(null)
  const [changes, setChanges] = useState<Edit[]>([])
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [message, setMessage] = useState('')
  const [authError, setAuthError] = useState('')
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null)
  const theme = useTheme()
  const drawerOpen = isCompact && showMobileNav
  const navigationVisible = isCompact ? drawerOpen : navigationOpen
  const navigationTrigger = useRef<HTMLButtonElement>(null)
  const drawerClose = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const messageTimer = useRef<number>(0)
  const navigate = (page: Page, detail?: string) => {
    window.location.hash = page + (detail ? '/' + detail : '')
    setLocation({ page, detail })
    setShowMobileNav(false)
  }
  function notify(text: string) {
    setMessage(text)
    window.clearTimeout(messageTimer.current)
    messageTimer.current = window.setTimeout(() => setMessage(''), 5500)
  }

  useEffect(() => {
    const change = () => setLocation(route())
    const keys = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && search.current) {
        event.preventDefault()
        search.current.focus()
      }
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('keydown', keys)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('keydown', keys)
      window.clearTimeout(messageTimer.current)
    }
  }, [])

  useEffect(() => {
    function layoutChange(event: MediaQueryListEvent) {
      setCompact(event.matches)
      if (!event.matches) setShowMobileNav(false)
    }
    compactLayout.addEventListener('change', layoutChange)
    return () => compactLayout.removeEventListener('change', layoutChange)
  }, [])

  useEffect(() => {
    if (!drawerOpen) return
    drawerClose.current?.focus()
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setShowMobileNav(false)
    }
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('keydown', escape)
      navigationTrigger.current?.focus()
    }
  }, [drawerOpen])

  useEffect(() => {
    if (!identity) return
    let valid = true
    let generation = 0
    const manager = identity
    const useToken = async (token: string) => {
      const activeSession = ++generation
      setToken(token)
      try {
        const account = await request<Profile>('/session', { method: 'POST' })
        if (valid && activeSession === generation) {
          setProfile(account)
          setAuthError('')
        }
      } catch (error) {
        if (valid && activeSession === generation) {
          setToken()
          setProfile(null)
          setAuthError((error as Error).message)
        }
      } finally {
        if (valid && activeSession === generation) setSigningIn(false)
      }
    }
    const expires = () => {
      generation++
      setToken()
      setProfile(null)
      setAuthError('Your session expired. Sign in again to continue.')
      setSigningIn(false)
    }
    const subscription = manager.events.addUserLoaded(user => void useToken(user.access_token))
    const expiry = manager.events.addAccessTokenExpired(expires)
    const boot = async () => {
      try {
        const query = new URLSearchParams(window.location.search)
        if (query.has('state') && (query.has('code') || query.has('error'))) {
          try {
            await manager.signinRedirectCallback()
          } finally {
            window.history.replaceState(null, '', window.location.pathname + window.location.hash)
          }
        } else {
          const user = await manager.getUser()
          if (user && !user.expired) await useToken(user.access_token)
          else if (valid) setSigningIn(false)
        }
      } catch (error) {
        if (valid) {
          setSigningIn(false)
          setAuthError((error as Error).message)
        }
      }
    }
    void boot()
    return () => { valid = false; subscription(); expiry() }
  }, [])

  async function signIn() {
    setSigningIn(true)
    try {
      await identity?.signinRedirect()
    } catch (error) {
      setSigningIn(false)
      setAuthError((error as Error).message)
    }
  }

  async function signOut() {
    if (!identity) return
    await request('/session', { method: 'DELETE' }).catch(() => undefined)
    setToken()
    setProfile(null)
    setLibrary([])
    setRow(null)
    try {
      await identity.signoutRedirect()
    } catch (error) {
      await identity.removeUser()
      setAuthError((error as Error).message)
    }
  }

  const signedIn = !!profile
  const isAdmin = profile?.roles.includes('admin') ?? false
  const canEdit = isAdmin || (profile?.roles.includes('reviewer') ?? false)
  const activeJobs = library.some(item => item.status === 'queued' || item.status === 'processing')
  const ready = library.filter(item => item.status === 'needs_review' || item.status === 'reviewed')
  const page = location.page
  const chosen = (page === 'review' ? location.detail : undefined) ?? ready[0]?.id
  const matches = ready.filter(item => item.name.toLocaleLowerCase().includes(sidebarQuery.toLocaleLowerCase()))

  async function loadLibrary() {
    const values = await request<RecordingSummary[]>('/recordings')
    setLibrary(values)
    setLoading(false)
  }

  useEffect(() => {
    if (!signedIn) return
    void loadLibrary().catch(error => { notify(error.message); setLoading(false) })
  }, [signedIn])

  useEffect(() => {
    if (!signedIn || !activeJobs || demo) return
    const timer = window.setInterval(() => void loadLibrary().catch(error => notify(error.message)), 4000)
    return () => window.clearInterval(timer)
  }, [signedIn, activeJobs])

  useEffect(() => {
    if (!signedIn || page !== 'recordings' || !recordingQuery.trim()) {
      setLibraryMatches(null)
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams({ q: recordingQuery.trim() })
      request<RecordingSummary[]>(`/recordings?${query}`, { signal: controller.signal }).then(setLibraryMatches)
        .catch(error => { if (!controller.signal.aborted) notify(error.message) })
    }, 220)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [signedIn, page, recordingQuery, library])

  useEffect(() => {
    if (!signedIn || page !== 'review' || !chosen) return
    const controller = new AbortController()
    let live = true
    setRow(null)
    setReviewQuery('')
    request<Recording>(`/recordings/${chosen}`, { signal: controller.signal }).then(result => { if (live) setRow(result) })
      .catch(error => { if (live && !controller.signal.aborted) notify(error.message) })
    return () => { live = false; controller.abort() }
  }, [signedIn, page, chosen])

  useEffect(() => {
    if (!signedIn) return
    let live = true
    if (page === 'evaluation') request('/evaluation').then(result => { if (live) setReport(result) }).catch(error => notify(error.message))
    if (page === 'training') request<Edit[]>('/training').then(result => { if (live) setChanges(result) }).catch(error => notify(error.message))
    if (page === 'audit' && isAdmin) request<AuditEvent[]>('/audit').then(result => { if (live) setEvents(result) }).catch(error => notify(error.message))
    return () => { live = false }
  }, [signedIn, isAdmin, page])

  function changeRow(update: Recording) {
    setRow(update)
    setLibrary(before => before.map(item => item.id === update.id ? update : item))
  }

  async function upload(file: File, models: string[], speakers: string) {
    const form = new FormData()
    form.append('file', file)
    form.append('models', models.join(','))
    form.append('speakers', speakers)
    const added = await request<RecordingSummary>('/recordings', { method: 'POST', body: form })
    setLibrary(before => [added, ...before])
    setRecordingQuery('')
    notify('Recording queued for transcription')
  }

  if (!profile) return <main className="sign-in">
    <div className="panel sign-in-card"><Brand /><h1>Sign in to Beebop</h1>
      <p className="muted">Review recordings and correct speaker-attributed transcriptions on your workstation.</p>
      {authError && <p className="error-message" role="alert">{authError}</p>}
      {identity ? <button className="raised primary" disabled={signingIn} onClick={() => void signIn()}>{signingIn ? 'Connecting…' : 'Continue with SSO'}</button>
        : <p className="error-message">The local identity provider is unconfigured.</p>}
    </div>
  </main>

  function sidebarList(label: string, subset: RecordingSummary[]) {
    if (!subset.length) return null
    return <section className="sidebar-section"><h2 className="field-label">{label}</h2>{subset.map(item =>
      <button key={item.id} className={`recording-link ${chosen === item.id ? 'selected' : ''}`}
        onClick={() => navigate('review', item.id)}>
        <strong>{item.name}</strong>
        <span>{fmtTime(item.duration)} · {item.speaker_count} {item.speaker_count === 1 ? 'speaker' : 'speakers'}{item.flag_count ? ` · ${item.flag_count} ${item.flag_count === 1 ? 'flag' : 'flags'}` : ''}</span>
      </button>)}</section>
  }

  const available = features.filter(item => item.id !== 'audit' || isAdmin)
  const navigation = [homeItem, ...available.filter(item => item.id !== 'settings')]
  const label = page === 'home' ? homeItem.label : features.find(item => item.id === page)?.label
  return <div className={`app-shell is-${page} ${navigationOpen ? '' : 'nav-collapsed'}`}>
    {drawerOpen && <div className="mobile-scrim" aria-hidden="true" onClick={() => setShowMobileNav(false)} />}
    <aside id="workspace-navigation" className={`sidebar ${drawerOpen ? 'is-open' : ''}`}>
      <div className="sidebar-header">
        <button className="brand-home" onClick={() => navigate('home')} aria-label="Beebop home"><Brand /></button>
        <button className="icon-button drawer-close" ref={drawerClose} onClick={() => setShowMobileNav(false)} aria-label="Close navigation"><X size={21} /></button>
      </div>
      <nav aria-label="Workspace">
        {navigation.map(({ label, id, icon: Icon }) => <button
          key={id} className={`nav-link ${page === id ? 'active' : ''}`} aria-current={page === id ? 'page' : undefined}
          onClick={() => navigate(id)}><Icon size={18} /><span>{label}</span>
          {id === 'review' && library.some(item => item.status === 'needs_review') &&
            <span className="nav-count">{library.filter(item => item.status === 'needs_review').length}</span>}</button>)}
      </nav>
      {page === 'review' && <div className="review-library">
        {canEdit && <button className="raised primary sidebar-upload" onClick={() => navigate('recordings')}><Upload size={17} />Upload recording</button>}
        <input type="search" value={sidebarQuery} placeholder="Search recordings" aria-label="Search recordings"
          onChange={event => setSidebarQuery(event.target.value)} />
        {sidebarList('Needs review', matches.filter(item => item.status === 'needs_review'))}
        {sidebarList('Reviewed', matches.filter(item => item.status === 'reviewed'))}
        {!matches.length && sidebarQuery && <p className="muted">No matching recordings.</p>}
      </div>}
    </aside>
    <div className="application" inert={drawerOpen}>
      <header className="topbar">
        <div className="workspace-label">
          <button className="icon-button panel-toggle" ref={navigationTrigger} aria-label={navigationVisible ? 'Collapse navigation' : 'Open navigation'}
            aria-controls="workspace-navigation" aria-expanded={navigationVisible} title={navigationVisible ? 'Collapse navigation' : 'Open navigation'}
            onClick={() => isCompact ? setShowMobileNav(!drawerOpen) : setNavigationOpen(!navigationOpen)}>{isCompact ? <Menu size={20} />
              : navigationVisible ? <PanelLeftClose size={19} /> : <PanelLeftOpen size={19} />}</button>
          {row && page === 'review' ? <><strong className="desktop-title">{label}</strong><h1 className="mobile-title">{row.name}</h1></> : <strong>{label}</strong>}
          {demo && <Pill tone="amber">Sample data</Pill>}
        </div>
        {page === 'review' && <label className="global-search"><Search size={17} /><input type="search" placeholder="Search words, speakers"
          aria-label="Search words or speakers" ref={search} value={reviewQuery} onChange={event => setReviewQuery(event.target.value)} /><kbd>Ctrl K</kbd></label>}
        <div className="header-tools">
          <span className="local-status"><i />{demo ? 'Offline demo' : 'Local inference'}</span>
          {row && page === 'review' && <button className="icon-button panel-toggle" aria-label={inspectorOpen ? 'Collapse review sidebar' : 'Open review sidebar'}
            aria-controls="review-inspector" aria-expanded={inspectorOpen} title={inspectorOpen ? 'Collapse review sidebar' : 'Open review sidebar'}
            onClick={() => setInspectorOpen(!inspectorOpen)}>{inspectorOpen ? <PanelRightClose size={19} /> : <PanelRightOpen size={19} />}</button>}
          <div className="topbar-slot" ref={setToolbarSlot} />
          <SettingsMenu profile={profile} onOpen={section => navigate('settings', section)} onSignOut={() => void signOut()} />
        </div>
      </header>
      {page === 'home' ? <Home name={demo ? '' : profile.name.trim()} available={available} canEdit={canEdit} canUpload={canEdit && !demo} />
      : page === 'review' ? row && chosen === row.id ? <Review key={row.id} row={row} search={reviewQuery} canEdit={canEdit} onChange={changeRow} notify={notify} toolbar={toolbarSlot}
        inspectorOpen={inspectorOpen} onShowInspector={() => setInspectorOpen(true)} />
        : (loading || chosen) && !message ? <p className="app-empty muted">Loading transcript…</p> : <ReviewEmpty onUpload={() => navigate('recordings')} />
      : page === 'recordings' ? <Recordings recordings={libraryMatches ?? library} total={library.length} canEdit={canEdit} onUpload={upload} onOpen={id => navigate('review', id)} query={recordingQuery} onQuery={setRecordingQuery} />
      : page === 'evaluation' ? <Evaluation report={report} />
      : page === 'training' ? <Training changes={changes} canEdit={canEdit} onOpen={id => navigate('review', id)} recordings={library}
        onExport={async params => { await download(`/training/manifest?${params}`); notify('Training manifest exported') }} />
      : page === 'settings' ? <SettingsPage profile={profile} section={location.detail} theme={theme.choice} onTheme={theme.choose}
        navigationOpen={navigationOpen} reviewOpen={inspectorOpen} onNavigation={setNavigationOpen} onReview={setInspectorOpen}
        onSelect={section => navigate('settings', section)} onSignOut={() => void signOut()} />
      : isAdmin ? <AuditLog events={events} /> : <p className="app-empty">The audit log requires an admin role.</p>}
    </div>
    {message && <div className="toast" role="status">{message}<button className="icon-button" aria-label="Dismiss message" onClick={() => setMessage('')}><X size={16} /></button></div>}
  </div>
}
