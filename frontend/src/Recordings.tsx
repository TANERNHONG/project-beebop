import { Check, Circle, FileAudio, Search, Upload, X } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { fmtTime, formattedDate, formattedTime, modelNames, type RecordingSummary } from './types'
import { Info, PageHeader, Panel, Pill } from './ui'
import './recordings.css'

type Props = {
  recordings: RecordingSummary[]
  total: number
  canEdit: boolean
  onUpload: (file: File, models: string[], speakers: string) => Promise<void>
  onOpen: (id: string) => void
  query: string
  onQuery: (value: string) => void
}

const formats = ['.wav', '.flac', '.mp3', '.m4a', '.ogg']
const models = ['meralion', 'polyglot', 'whisper'].map(id => ({ id, label: modelNames[id] }))
const speakerOptions = [
  { value: 'auto', label: 'Auto' },
  { value: '2', label: '2' },
  { value: '3', label: '3' },
  { value: '4+', label: '4+' },
]
const statusMeta = {
  queued: ['Queued', 'muted'],
  processing: ['Processing', 'blue'],
  needs_review: ['Needs review', 'amber'],
  reviewed: ['Reviewed', 'green'],
  no_speech: ['No speech found', 'red'],
  failed: ['Failed', 'red'],
} as const
const filters = [
  { value: 'all', label: 'All' },
  { value: 'needs_review', label: 'Needs review' },
  { value: 'reviewed', label: 'Reviewed' },
] as const
const stages = [
  { label: 'Ingest and archive', min: 0 },
  { label: 'Find speakers', min: 12 },
  { label: 'Transcribe', min: 29 },
  { label: 'Align words and vote', min: 68 },
  { label: 'Check disputed words', min: 90 },
]

function UploadForm({ onUpload }: Pick<Props, 'onUpload'>) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [speakers, setSpeakers] = useState('auto')
  const [selected, setSelected] = useState(models.map(model => model.id))
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')

  function select(file: File) {
    if (!formats.some(format => file.name.toLowerCase().endsWith(format))) {
      setError('Choose a WAV, FLAC, MP3, M4A or OGG audio file.')
      return
    }
    if (file.size === 0) {
      setError('This audio file is empty.')
      return
    }
    setFile(file)
    setError('')
  }

  function toggleModel(id: string) {
    setSelected(current => current.includes(id)
      ? current.filter(model => model !== id)
      : [...current, id])
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || uploading || !selected.length) return
    setError('')
    setUploading(true)
    try {
      await onUpload(file, models.filter(model => selected.includes(model.id)).map(model => model.id), speakers)
      setFile(undefined)
      if (fileInput.current) fileInput.current.value = ''
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The recording could not be uploaded.')
    } finally {
      setUploading(false)
    }
  }

  return (
    <form className="recordings-form" onSubmit={submit}>
      <input
        ref={fileInput}
        type="file"
        accept={formats.join(',')}
        hidden
        onChange={event => {
          const next = event.currentTarget.files?.[0]
          if (next) select(next)
          event.currentTarget.value = ''
        }}
      />
      <div
        className={`recordings-drop ${dragging ? 'is-dragging' : ''}`}
        onDragOver={event => { event.preventDefault(); if (!uploading) setDragging(true) }}
        onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
            setDragging(false)
          }
        }}
        onDrop={event => {
          event.preventDefault()
          setDragging(false)
          if (uploading) return
          const next = event.dataTransfer.files[0]
          if (event.dataTransfer.files.length > 1) {
            setError('Upload one recording at a time.')
          } else if (next) {
            select(next)
          }
        }}
      >
        <button
          className="recordings-drop-trigger"
          type="button"
          onClick={() => fileInput.current?.click()}
          disabled={uploading}
        >
          {file ? <FileAudio size={24} /> : <Upload size={24} />}
          <strong>{file ? file.name : 'Drop audio here, or browse'}</strong>
          <span>{file
            ? `${(file.size / 1048576).toLocaleString('en', { maximumFractionDigits: 2 })} MB · choose a different file`
            : 'WAV, FLAC, MP3, M4A or OGG. The file stays on this server.'}</span>
        </button>
        {file && (
          <button
            className="recordings-remove"
            type="button"
            aria-label="Remove selected recording"
            disabled={uploading}
            onClick={() => { setFile(undefined); setError('') }}
          ><X size={18} /></button>
        )}
      </div>
      <fieldset disabled={uploading}>
        <legend><span className="label-row">Expected speakers<Info topic="expected speakers">
          Auto lets the speaker finder decide. Pick a count when you know it to get cleaner speaker turns.</Info></span></legend>
        <div className="recordings-switch">
          {speakerOptions.map(option => (
            <label key={option.value}>
              <input type="radio" name="speakers" value={option.value}
                checked={speakers === option.value} onChange={() => setSpeakers(option.value)} />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={uploading}>
        <legend><span className="label-row">Transcribe with<Info topic="transcription models">
          Each model transcribes the whole recording. Where they disagree, SEA-LION picks a reading and the phrase is flagged for review.</Info></span></legend>
        <div className="recordings-models">
          {models.map(model => (
            <label key={model.id}>
              <input type="checkbox" checked={selected.includes(model.id)} onChange={() => toggleModel(model.id)} />
              {model.label}
            </label>
          ))}
        </div>
      </fieldset>
      {error && <p className="recordings-error" role="alert">{error}</p>}
      <button className="recordings-button recordings-primary" type="submit"
        disabled={!file || !selected.length || uploading}>
        {uploading ? 'Uploading…' : 'Upload and transcribe'}
      </button>
    </form>
  )
}

function Job({ job }: { job: RecordingSummary }) {
  const stage = stages.reduce((current, step, index) => job.progress >= step.min ? index : current, 0)
  const detail = job.stage.split(' · ').slice(1).join(' · ')
  return (
    <article className="recordings-job">
      <div className="recordings-job-name">
        <strong>{job.name}</strong>
        <span>{job.duration ? `${fmtTime(job.duration)} · ` : ''}started {formattedTime(job.created_at)}</span>
      </div>
      <ol className="recordings-stages">
        {stages.map((step, index) => {
          const current = index === stage
          const finished = index < stage
          return (
            <li key={step.label} className={current ? 'is-current' : finished ? 'is-finished' : ''}
              aria-current={current ? 'step' : undefined}>
              {finished ? <Check size={15} aria-hidden="true" /> : <Circle size={10} aria-hidden="true" />}
              <span>{step.label}</span>
              {current && detail && <small>{detail}</small>}
            </li>
          )
        })}
      </ol>
      <progress className="recordings-progress" aria-label={`Transcription progress for ${job.name}`}
        max={100} value={job.progress} />
      <div className="recordings-job-progress"><span>{job.progress}%</span></div>
    </article>
  )
}

export default function Recordings({ recordings, total, canEdit, onUpload, onOpen, query, onQuery }: Props) {
  const [filter, setFilter] = useState<(typeof filters)[number]['value']>('all')
  const running = recordings.filter(recording => recording.status === 'processing')
  const queued = recordings.filter(recording => recording.status === 'queued')
  const visible = recordings.filter(recording => filter === 'all' || recording.status === filter)

  return (
    <div className="page recordings-view">
      <PageHeader kicker="Library" title="Recordings">
        <label className="recordings-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" aria-label="Search recordings by name, speaker, or word"
            placeholder="Search name, speaker, word" value={query} onChange={event => onQuery(event.target.value)} />
        </label>
      </PageHeader>

      <div className={`recordings-top ${canEdit ? '' : 'is-read-only'}`}>
        {canEdit && <Panel label="New recording"><UploadForm onUpload={onUpload} /></Panel>}
        <Panel label="Processing" tools={running.length > 0
          ? <Pill tone="blue">{running.length} running</Pill>
          : queued.length > 0 ? <Pill tone="muted">{queued.length} queued</Pill> : undefined}>
          <div className="recordings-jobs">
            {running.map(job => <Job key={job.id} job={job} />)}
            {queued.map(job => (
              <p className="recordings-queued" key={job.id}><strong>{job.name}</strong><span>Queued</span></p>
            ))}
            {running.length + queued.length === 0
              ? <p className="recordings-empty">No recordings are processing.</p>
              : <p className="recordings-job-note">You can close this page. The job keeps running and moves to Review when done.</p>}
          </div>
        </Panel>
      </div>

      <Panel label="All recordings" tools={<>
        <Pill>{query ? `${recordings.length} of ${total}` : total}</Pill>
        <div className="recordings-switch recordings-filters" aria-label="Filter recordings">
          {filters.map(option => (
            <button type="button" key={option.value} aria-pressed={filter === option.value}
              onClick={() => setFilter(option.value)}>{option.label}</button>
          ))}
        </div>
      </>}>
        <div className="recordings-table-wrap">
          <table className="recordings-table">
            <thead><tr><th>Name</th><th>Length</th><th>Speakers</th><th>Status</th><th>Flags</th><th>Uploaded</th>
              <th aria-label="Actions" /></tr></thead>
            <tbody>
              {visible.map(recording => {
                const [label, tone] = statusMeta[recording.status]
                const reviewable = recording.status === 'needs_review' || recording.status === 'reviewed'
                return (
                  <tr key={recording.id}>
                    <td className="recordings-name" title={recording.filename}>{recording.name}</td>
                    <td className="recordings-mono">{recording.duration == null ? '–' : fmtTime(recording.duration)}</td>
                    <td>{recording.speaker_count || '–'}</td>
                    <td><Pill tone={tone}>{label}</Pill></td>
                    <td>{reviewable ? recording.flag_count : '–'}</td>
                    <td className="recordings-uploaded">{formattedDate(recording.created_at)}</td>
                    <td className="recordings-action">
                      {(reviewable || recording.status === 'no_speech') && <button className="recordings-button"
                        type="button" onClick={() => onOpen(recording.id)}>
                        {recording.status === 'needs_review' && canEdit ? 'Review' : 'Open'}
                      </button>}
                    </td>
                  </tr>
                )
              })}
              {visible.length === 0 && <tr><td colSpan={7} className="recordings-empty">
                {query || filter !== 'all' ? 'No recordings match this view.' : 'No recordings yet.'}
              </td></tr>}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}
