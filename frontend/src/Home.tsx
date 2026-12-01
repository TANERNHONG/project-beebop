import { AudioLines, ChartNoAxesColumnIncreasing, Database, History, List, MessageCircle, Settings } from 'lucide-react'
import './home.css'

export const features = [
  { id: 'recordings', label: 'Recordings', icon: List, description: 'Browse the audio library and check transcription progress.' },
  { id: 'review', label: 'Review', icon: AudioLines, description: 'Play a recording alongside its speaker-attributed transcript.' },
  { id: 'evaluation', label: 'Evaluation', icon: ChartNoAxesColumnIncreasing, description: 'Compare transcription accuracy and processing speed.' },
  { id: 'training', label: 'Training data', icon: Database, description: 'Explore the corrections saved during transcript review.' },
  { id: 'audit', label: 'Audit log', icon: History, description: 'See who viewed, edited, or exported a recording.' },
  { id: 'settings', label: 'Settings', icon: Settings, description: 'Manage your appearance, sign-in methods, and access.' },
] as const

type Feature = typeof features[number]
export type Page = Feature['id'] | 'home'

export function Home({ name, available, canEdit, canUpload }: {
  name: string
  available: readonly Feature[]
  canEdit: boolean
  canUpload: boolean
}) {
  function description(feature: Feature) {
    if (feature.id === 'recordings' && canUpload) return 'Upload audio, track transcription progress, and browse your library.'
    if (feature.id === 'review' && canEdit) return 'Listen to flagged phrases, compare model outputs, and correct the transcript.'
    if (feature.id === 'training' && canEdit) return 'Explore reviewer corrections and export training examples.'
    return feature.description
  }

  return <main className="page home-page">
    <header className="marine-banner home-welcome">
      <div className="home-greeting">
        <h1>{name ? `Welcome back, ${name}.` : 'Welcome back.'}</h1>
        <p><MessageCircle size={19} aria-hidden="true" />What would you like to work on today?</p>
      </div>
    </header>
    <nav className="home-features" aria-label="Workspace features">
      {available.map(feature => {
        const { id, label, icon: Icon } = feature
        return <a key={id} className={`home-feature feature-${id}`} href={`#${id}`}>
          <span className="feature-icon"><Icon size={22} aria-hidden="true" /></span>
          <div><h2>{label}</h2><p>{description(feature)}</p></div>
        </a>
      })}
    </nav>
  </main>
}
