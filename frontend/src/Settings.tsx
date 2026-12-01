import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, ExternalLink, LogOut, Monitor, Moon, Settings as Gear, ShieldCheck, Sun, UserRound, UsersRound } from 'lucide-react'
import { accountLinks, demo } from './client'
import type { Profile } from './types'
import { Pill, type ThemeChoice } from './ui'
import './settings.css'

const sections = [
  { id: 'account', label: 'Account', description: 'Profile and sign-in', icon: UserRound },
  { id: 'appearance', label: 'Appearance', description: 'Theme and workspace panels', icon: Sun },
  { id: 'security', label: 'Security', description: 'Two-factor authentication and sessions', icon: ShieldCheck },
  { id: 'access', label: 'User access', description: 'Roles and permissions', icon: UsersRound },
] as const

type Section = typeof sections[number]['id']
const roleNames: Record<string, string> = { viewer: 'Viewer', reviewer: 'Reviewer', admin: 'Admin' }

function roles(profile: Profile) {
  return profile.roles.map(role => roleNames[role] ?? role)
}

function AccountMark({ name }: { name: string }) {
  return <span className="account-mark" aria-hidden="true">
    {name.trim().split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase() || '?'}
  </span>
}

export function SettingsMenu({ profile, onOpen, onSignOut }: {
  profile: Profile
  onOpen: (section?: Section) => void
  onSignOut: () => void
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    first.current?.focus()
    const dismiss = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && root.current && !root.current.contains(event.target)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  function navigate(section?: Section) {
    setOpen(false)
    onOpen(section)
  }

  return <div className="settings-wrap" ref={root}>
    <button className="settings-trigger" ref={trigger} aria-label="Settings" aria-expanded={open} aria-controls="settings-shortcuts"
      onClick={() => setOpen(value => !value)} title="Settings"><Gear size={17} /><span>Settings</span></button>
    {open && <section className="settings-popover" id="settings-shortcuts" aria-label="Settings shortcuts">
      <div className="settings-account-summary">
        <AccountMark name={profile.name} />
        <div><strong>{profile.name}</strong><p>{roles(profile).join(' · ')}</p></div>
        <Pill tone={demo ? 'blue' : 'green'}>{demo ? 'Sample' : '2FA required'}</Pill>
      </div>
      <div className="settings-shortcuts">
        {sections.slice(1).map(({ id, label, description, icon: Icon }, index) =>
          <button key={id} ref={index === 0 ? first : undefined} onClick={() => navigate(id)}>
            <Icon size={18} /><span><strong>{label}</strong><small>{description}</small></span><ChevronRight size={16} />
          </button>)}
      </div>
      <div className="settings-menu-foot">
        <button className="plain" onClick={() => navigate()}><Gear size={16} /> Open settings</button>
        {!demo && <button className="plain" onClick={() => { setOpen(false); onSignOut() }}><LogOut size={16} /> Sign out</button>}
      </div>
    </section>}
  </div>
}

function ConsoleLink({ href, children }: { href?: string; children: ReactNode }) {
  return href ? <a className="settings-link" href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink size={15} /></a> :
    <span className="settings-availability">{demo ? 'Available with a signed-in account' : 'Account console unavailable'}</span>
}

const themeOptions = [
  { id: 'system', label: 'System', detail: 'Follow device settings', icon: Monitor },
  { id: 'light', label: 'Day watch', detail: 'Chart white, naval navy, hull red', icon: Sun },
  { id: 'dark', label: 'Night watch', detail: 'Deep sea under a binnacle lamp', icon: Moon },
] as const

const permissions = [
  { label: 'Play audio, read transcripts and download transcript exports', roles: ['viewer', 'reviewer', 'admin'] },
  { label: 'Upload recordings, correct transcripts and complete reviews', roles: ['reviewer', 'admin'] },
  { label: 'Export training manifests', roles: ['reviewer', 'admin'] },
  { label: 'Read the Beebop audit log', roles: ['admin'] },
]

type SettingsProps = {
  profile: Profile
  section?: string
  theme: ThemeChoice
  onTheme: (choice: ThemeChoice) => void
  navigationOpen: boolean
  reviewOpen: boolean
  onNavigation: (open: boolean) => void
  onReview: (open: boolean) => void
  onSelect: (section: Section) => void
  onSignOut: () => void
}

function SettingsCard({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <section className="settings-card">
    <h2>{title}</h2>{description && <p className="settings-description">{description}</p>}{children}
  </section>
}

export function SettingsPage({ profile, section, theme, onTheme, navigationOpen, reviewOpen, onNavigation, onReview, onSelect, onSignOut }: SettingsProps) {
  const current = sections.find(item => item.id === section)?.id ?? 'account'
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    window.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
  }, [current])

  return <main className="page settings-page">
    <header className="marine-banner settings-banner">
      <p className="kicker">ST Marine</p><h1 tabIndex={-1} ref={heading}>Settings</h1>
      <p>Manage your workspace, sign-in, and access.</p>
    </header>
    <nav className="settings-nav" aria-label="Settings sections">
      {sections.map(({ id, label, icon: Icon }) => <button key={id} aria-current={current === id ? 'page' : undefined} onClick={() => onSelect(id)}>
        <Icon size={17} />{label}
      </button>)}
    </nav>
    <div className="settings-content">
      {current === 'account' && <>
        <SettingsCard title="Account">
          <div className="settings-detail-row"><div className="settings-account-summary">
            <AccountMark name={profile.name} /><div><strong>{profile.name}</strong><p>{demo ? 'Sample workspace' : 'Keycloak single sign-on'}</p></div>
          </div><ConsoleLink href={accountLinks?.account}>Manage account</ConsoleLink></div>
          <div className="settings-detail-row"><strong>Beebop roles</strong>
            <div className="settings-roles">{roles(profile).map(role => <Pill key={role} tone="blue">{role}</Pill>)}</div>
          </div>
        </SettingsCard>
        {!demo && <SettingsCard title="Current session">
          <div className="settings-detail-row"><p>End your Beebop and Keycloak session on this device.</p>
            <button className="raised" onClick={onSignOut}><LogOut size={16} /> Sign out</button>
          </div>
        </SettingsCard>}
      </>}
      {current === 'appearance' && <>
        <SettingsCard title="Theme" description="Choose how Beebop looks on this device.">
          <div className="theme-options">
            {themeOptions.map(({ id, label, detail, icon: Icon }) => <button key={id} aria-pressed={theme === id} onClick={() => onTheme(id)}>
              <Icon size={21} /><strong>{label}</strong><small>{detail}</small>{theme === id && <Check size={17} className="theme-check" />}
            </button>)}
          </div>
        </SettingsCard>
        <SettingsCard title="Workspace panels">
          <label className="settings-detail-row settings-check"><span><strong>Navigation sidebar</strong><small>Show the workspace navigation on desktop.</small></span>
            <input type="checkbox" checked={navigationOpen} onChange={event => onNavigation(event.target.checked)} />
          </label>
          <label className="settings-detail-row settings-check"><span><strong>Review sidebar</strong><small>Show flags, pipeline details, and speaker tools in Review.</small></span>
            <input type="checkbox" checked={reviewOpen} onChange={event => onReview(event.target.checked)} />
          </label>
        </SettingsCard>
      </>}
      {current === 'security' && <>
        <SettingsCard title="Two-factor authentication" description="Beebop requires a second factor through Keycloak for signed-in sessions.">
          <div className="settings-detail-row">
            <div><strong>Authenticator app</strong><p>Use Keycloak to enroll or change your time-based one-time password (TOTP).</p></div>
            <ConsoleLink href={accountLinks?.factors}>Manage sign-in methods</ConsoleLink>
          </div>
        </SettingsCard>
        <SettingsCard title="Sessions">
          <div className="settings-detail-row">
            <div><strong>Signed-in devices</strong><p>Review device activity and end sessions in Keycloak.</p></div>
            <ConsoleLink href={accountLinks?.sessions}>View sessions</ConsoleLink>
          </div>
        </SettingsCard>
        <SettingsCard title="Account recovery" description="If you lose access to your authenticator, contact your identity administrator to verify your identity and re-enroll." />
      </>}
      {current === 'access' && <>
        <SettingsCard title="Your access" description="Your permissions come from the Beebop roles assigned in Keycloak.">
          <div className="settings-detail-row"><strong>{profile.name}</strong>
            <div className="settings-roles">{roles(profile).map(role => <Pill key={role} tone="blue">{role}</Pill>)}</div>
          </div>
        </SettingsCard>
        <SettingsCard title="Role permissions">
          <div className="settings-table-wrap" tabIndex={0} role="region" aria-label="Beebop role permissions">
            <table className="settings-table">
              <thead><tr><th scope="col">Permission</th>{Object.values(roleNames).map(role => <th key={role} scope="col">{role}</th>)}</tr></thead>
              <tbody>{permissions.map(permission => <tr key={permission.label}>
                <th scope="row">{permission.label}</th>{Object.keys(roleNames).map(role => <td key={role}>
                  {permission.roles.includes(role) ? <><Check size={17} aria-hidden="true" /><span className="sr-only">Allowed</span></> : <><span aria-hidden="true">—</span><span className="sr-only">Unavailable</span></>}
                </td>)}
              </tr>)}</tbody>
            </table>
          </div>
        </SettingsCard>
        <SettingsCard title="User administration" description="Identity administrators provision, change, and remove user access in Keycloak. Contact your identity administrator to request a change.">
          {profile.roles.includes('admin') && <div className="settings-detail-row">
            <div><strong>Keycloak administration</strong><p>Requires delegated identity administration permissions.</p></div>
            <ConsoleLink href={accountLinks?.admin}>Open admin console</ConsoleLink>
          </div>}
        </SettingsCard>
      </>}
    </div>
  </main>
}
