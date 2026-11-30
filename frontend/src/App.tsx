import { useEffect, useRef, useState } from 'react'
import { AudioLines, ChartNoAxesColumnIncreasing, Contrast, Database, History, List, LogOut, Menu, Moon, Search, Sun, Upload, X } from 'lucide-react'
import { AuditLog, Evaluation, Training } from './Auxiliary'
import { demo, download, identity, request, setToken } from './client'
import Recordings from './Recordings'
import { Review, ReviewEmpty } from './Review'
import { fmtTime, type AuditEvent, type Edit, type Profile, type Recording, type RecordingSummary } from './types'
import { Pill, useTheme, type ThemeChoice } from './ui'

const themeOrder: ThemeChoice[] = ['system', 'light', 'dark']
const themeIcons = { system: Contrast, light: Sun, dark: Moon }

const navigation = [
  { id: 'recordings', label: 'Recordings', icon: List },
  { id: 'review', label: 'Review', icon: AudioLines },
  { id: 'evaluation', label: 'Evaluation', icon: ChartNoAxesColumnIncreasing },
  { id: 'training', label: 'Training data', icon: Database },
  { id: 'audit', label: 'Audit log', icon: History },
] as const
type Page = typeof navigation[number]['id']
type Location = { page: Page; recordingId?: string }

function route(): Location {
  const [requested, id] = window.location.hash.slice(1).split('/')
  const page = navigation.find(item => item.id === requested)?.id
  return { page: page ?? (demo ? 'review' : 'recordings'), recordingId: id }
}

function Brand() {
  return <span className="brand"><span className="brand-icon"><AudioLines size={20} strokeWidth={2.5} /></span>
    <span>Bee<span>bop</span></span></span>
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
  const [accountOpen, setAccountOpen] = useState(false)
  const [report, setReport] = useState<unknown>(null)
  const [changes, setChanges] = useState<Edit[]>([])
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [message, setMessage] = useState('')
  const [authError, setAuthError] = useState('')
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null)
  const theme = useTheme()
  const ThemeIcon = themeIcons[theme.choice]
  const nextTheme = themeOrder[(themeOrder.indexOf(theme.choice) + 1) % themeOrder.length]
  const search = useRef<HTMLInputElement>(null)
  const messageTimer = useRef<number>(0)
  const navigate = (page: Page, recordingId?: string) => {
    window.location.hash = page + (recordingId ? '/' + recordingId : '')
    setLocation({ page, recordingId })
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
  const chosen = location.recordingId ?? ready[0]?.id
  const page = location.page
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

  const label = navigation.find(item => item.id === page)?.label
  return <div className={`app-shell is-${page}`}>
    {showMobileNav && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setShowMobileNav(false)} />}
    <aside className={`sidebar ${showMobileNav ? 'is-open' : ''}`}>
      <button className="brand-home" onClick={() => navigate('recordings')} aria-label="Beebop recordings"><Brand /></button>
      <nav aria-label="Workspace">
        {navigation.filter(item => item.id !== 'audit' || isAdmin).map(({ label, id, icon: Icon }) => <button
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
    <div className="application">
      <header className="topbar">
        <div className="workspace-label">
          <button className="icon-button mobile-toggle" aria-label="Open navigation" aria-expanded={showMobileNav} onClick={() => setShowMobileNav(true)}><Menu size={21} /></button>
          {row && page === 'review' ? <><strong className="desktop-title">{label}</strong><h1 className="mobile-title">{row.name}</h1></> : <strong>{label}</strong>}
          {demo && <Pill tone="amber">Sample data</Pill>}
        </div>
        {page === 'review' && <label className="global-search"><Search size={17} /><input type="search" placeholder="Search words, speakers"
          aria-label="Search words or speakers" ref={search} value={reviewQuery} onChange={event => setReviewQuery(event.target.value)} /><kbd>Ctrl K</kbd></label>}
        <div className="header-tools">
          <span className="local-status"><i />{demo ? 'Offline demo' : 'Local inference'}</span>
          <button className="icon-button theme-toggle" onClick={() => theme.choose(nextTheme)}
            aria-label={`Theme: ${theme.choice}. Switch to ${nextTheme}`} title={`Theme: ${theme.choice}`}><ThemeIcon size={19} /></button>
          <div className="topbar-slot" ref={setToolbarSlot} />
          <div className="account-wrap">
            <button className="account" onClick={() => setAccountOpen(!accountOpen)} aria-label="Account" aria-expanded={accountOpen}>
              {profile.name.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase()}
            </button>
            {accountOpen && <div className="menu account-menu"><strong>{profile.name}</strong><span className="muted">{profile.roles.join(', ')}</span>
              {!demo && <button onClick={() => void signOut()}><LogOut size={16} /> Sign out</button>}</div>}
          </div>
        </div>
      </header>
      {page === 'review' ? row && chosen === row.id ? <Review key={row.id} row={row} search={reviewQuery} canEdit={canEdit} onChange={changeRow} notify={notify} toolbar={toolbarSlot} />
        : (loading || chosen) && !message ? <p className="app-empty muted">Loading transcript…</p> : <ReviewEmpty onUpload={() => navigate('recordings')} />
      : page === 'recordings' ? <Recordings recordings={libraryMatches ?? library} total={library.length} canEdit={canEdit} onUpload={upload} onOpen={id => navigate('review', id)} query={recordingQuery} onQuery={setRecordingQuery} />
      : page === 'evaluation' ? <Evaluation report={report} />
      : page === 'training' ? <Training changes={changes} canEdit={canEdit} onOpen={id => navigate('review', id)} recordings={library}
        onExport={async params => { await download(`/training/manifest?${params}`); notify('Training manifest exported') }} />
      : isAdmin ? <AuditLog events={events} /> : <p className="app-empty">The audit log requires an admin role.</p>}
    </div>
    {message && <div className="toast" role="status">{message}<button className="icon-button" aria-label="Dismiss message" onClick={() => setMessage('')}><X size={16} /></button></div>}
  </div>
}
