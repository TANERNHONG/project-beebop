export type Status = 'queued' | 'processing' | 'needs_review' | 'reviewed' | 'no_speech' | 'failed'

export type RecordingSummary = {
  id: string
  name: string
  filename: string
  sha256: string
  status: Status
  duration: number
  progress: number
  stage: string
  created_at: string
  revision: number
  speaker_count: number
  flag_count: number
  archive_format: string | null
  audio_ready: boolean
}

export type Word = {
  text: string
  start: number
  end: number
  flagged: boolean
  overlap: boolean
  agreement: number | null
  estimated?: boolean
  join_left?: boolean
}

export type Candidate = { model_id: string; model_commit: string; text: string }
export type Segment = {
  id: string
  start: number
  end: number
  speaker: string
  speaker_name: string
  initial_text: string
  text: string
  words: Word[]
  candidates: Candidate[]
  flags: string[]
  resolved: boolean
  version: number
}

export type Turn = { start: number; end: number; speaker: string }
export type Recording = RecordingSummary & {
  speakers: Record<string, string>
  guideline_version: string
  peaks: number[]
  diarization: { regular?: Turn[]; exclusive?: Turn[] }
  segments: Segment[]
  options: { models: string[]; num_speakers?: number; min_speakers?: number }
  model_revisions?: Record<string, { model_id?: string; model_commit?: string }>
}

export type Edit = {
  id: string
  recording_id: string
  recording_name: string
  segment_id: string
  version: number
  action: string
  editor: string
  guideline_version: string
  created_at: string
  before: Partial<Segment>
  after: Segment
}

export type AuditEvent = {
  id: string
  actor: string
  action: string
  object_id: string
  detail: Record<string, unknown>
  timestamp: string
}

export type Profile = { name: string; roles: string[]; guideline_version: string }

export const modelNames: Record<string, string> = {
  meralion: 'MERaLiON-3-3B',
  polyglot: 'Polyglot-Lion-1.7B',
  whisper: 'Whisper large-v3',
  'MERaLiON/MERaLiON-3-3B-ASR': 'MERaLiON-3-3B',
  'knoveleng/polyglot-lion-1.7b': 'Polyglot-Lion-1.7B',
  'openai/whisper-large-v3': 'Whisper large-v3',
}

export function fmtTime(seconds: number, decimal = false) {
  if (!Number.isFinite(seconds)) return '—'
  const whole = decimal ? Math.round(Math.max(0, seconds) * 10) : Math.floor(Math.max(0, seconds))
  const minutes = Math.floor(whole / (decimal ? 600 : 60))
  const remainder = decimal ? (whole % 600 / 10).toFixed(1).padStart(4, '0') : String(whole % 60).padStart(2, '0')
  return `${String(minutes).padStart(2, '0')}:${remainder}`
}

export function formattedTime(timestamp: string) {
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString('en-SG', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Singapore',
  })
}

export function formattedDate(timestamp: string) {
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('en-SG', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', timeZone: 'Asia/Singapore',
  })
}
