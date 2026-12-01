import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { BookOpen, Download, FileUp, Pause, Play, Search } from 'lucide-react'
import { audioUrl } from './client'
import { Info, Modal, PageHeader, Panel, Pill, Placeholder } from './ui'
import { fmtTime, formattedDate, type AuditEvent, type Edit, type RecordingSummary } from './types'
import './auxiliary.css'

const models = [
  ['meralion', 'MERaLiON-3-3B-ASR', 'A*STAR · primary'],
  ['polyglot', 'Polyglot-Lion-1.7B', 'Knovel · fast'],
  ['whisper', 'Whisper large-v3', 'OpenAI · baseline'],
  ['meralion+polyglot', 'MERaLiON + Polyglot-Lion', 'Pair vote'],
  ['meralion+whisper', 'MERaLiON + Whisper', 'Pair vote'],
  ['polyglot+whisper', 'Polyglot-Lion + Whisper', 'Pair vote'],
  ['ensemble-vote', 'Ensemble vote', 'Three models'],
  ['ensemble', 'Ensemble + SEA-LION', 'Vote, then constrained pick'],
]
const singleModels = new Set(['meralion', 'polyglot', 'whisper'])

const slices = [
  { id: 'clean-two-speaker', label: '2-speaker', population: 40, source: 'Clean 2-speaker · Part 3 separate rooms', color: '#2f6a92' },
  { id: 'room-audio', label: 'Room', population: 20, source: 'Room audio · Part 3 boundary mic', color: '#4a545c' },
  { id: 'code-switching', label: 'Code-switch', population: 20, source: 'Code-switching · Part 4', color: '#a8321f' },
  { id: 'phone-calls', label: 'Phone', population: 20, source: 'Phone calls · Part 6', color: '#1f7a52' },
  { id: 'synthetic', label: 'Synthetic', population: 20, source: 'Synthetic 3–4 speakers', color: '#8a6100' },
]

const gates = [
  ['S1', 'Ensemble beats best model'],
  ['S2', 'DER holds after baseline'],
  ['S3', 'No invented words'],
  ['S4', 'Same file, same transcript ×3'],
  ['S5', 'Zero outbound connections'],
  ['S6', '10 min audio fixed in 30 min'],
  ['S7', '1 h audio in 1 h'],
]
const pilotGates = new Set(['S6'])

const guidelineVersion = '1.2'
/** The design's target for reviewed speech before the first fine-tune. */
const fineTuneGoalHours = 100
const speakerActions = new Set(['rename', 'merge', 'split'])
const han = /\p{Script=Han}/u
const particles = /^(lah|leh|lor|meh|hor|sia|ah|la|le|lo|loh|mah|ma)$/
type JsonObject = Record<string, unknown>
const object = (value: unknown): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
const numeric = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null
const percent = (value: unknown) => {
  const number = numeric(value)
  return number === null ? '—' : `${(number * 100).toFixed(1)}%`
}
const isObject = (value: unknown): value is JsonObject =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const tokens = (text = '') => text.trim().split(/\s+/).filter(Boolean)
const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

function Toggle<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: readonly T[]
  onChange: (value: T) => void
}) {
  return <div className="aux-toggle" role="group" aria-label={label}>
    {options.map(option => <button key={option} type="button" aria-pressed={value === option}
      onClick={() => onChange(option)}>{option}</button>)}
  </div>
}

function MetricCard({ label, info, value, children }: { label: string; info?: ReactNode; value: ReactNode; children: ReactNode }) {
  return <div className="aux-stat">
    <p className="aux-micro label-row">{label}{info && <Info topic={label}>{info}</Info>}</p>
    <strong>{value}</strong>
    <p>{children}</p>
  </div>
}

function scoreCell(value: unknown, show: () => void) {
  const rate = numeric(object(value).rate)
  return rate === null ? '—' : <button className="aux-metric-button" type="button" onClick={show}
    title="Show run details">{percent(rate)}</button>
}

/** Faceted bar chart for the empty scorecard: three bars, the tallest in the accent colour. */
function ChartIllustration() {
  const bars = [[30, 24, false], [52, 38, false], [74, 54, true]] as const
  return <svg className="ill" viewBox="0 0 120 96" width="112" height="90" aria-hidden="true">
    <ellipse className="ground" cx="62" cy="88" rx="44" ry="5" />
    {bars.map(([x, height, accent]) => {
      const top = 86 - height
      return <g key={x}>
        <polygon className={accent ? 'a1' : 'f1'} points={`${x},${top} ${x + 6},${top - 4} ${x + 20},${top - 4} ${x + 14},${top}`} />
        <polygon className={accent ? 'a1' : 'f2'} points={`${x},${top} ${x + 14},${top} ${x + 14},86 ${x},86`} />
        <polygon className={accent ? 'a2' : 'f3'} points={`${x + 14},${top} ${x + 20},${top - 4} ${x + 20},82 ${x + 14},86`} />
      </g>
    })}
  </svg>
}

export function Evaluation({ report }: { report: unknown }) {
  const [imported, setImported] = useState<JsonObject>()
  const [importError, setImportError] = useState('')
  const [dataset, setDataset] = useState<'NSC eval set' | 'MNSC test' | 'Pilot'>('NSC eval set')
  const [provenance, setProvenance] = useState<{ title: string; data: unknown }>()
  const input = useRef<HTMLInputElement>(null)
  const data = imported ?? object(report)
  const scenarios = object(data.scenarios)
  const ensemble = object(scenarios.ensemble)
  const criteria = object(data.criteria)
  const firstGate = object(criteria.S1)
  const overall = object(ensemble.overall)
  const hasScores = Object.keys(scenarios).length > 0
  const coverage = Object.values(object(ensemble.coverage)).map(object)
  const unsupported = coverage.reduce((count, item) => count + Object.values(object(item.unsupported_words))
    .reduce<number>((total, row) => total + (Array.isArray(row) ? row.length : 0), 0), 0)
  const speedSamples = object(criteria.S7).recordings
  const speed = Array.isArray(speedSamples) && speedSamples.length
    ? speedSamples.reduce((maximum, row) => Math.max(maximum, numeric(object(row).elapsed_to_audio_ratio) ?? 0), 0) : null
  const rows = models.filter(([key]) => (!key.includes('+') && key !== 'ensemble-vote') || key in scenarios)

  async function loadReport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    try {
      const value = object(JSON.parse(await file.text()))
      if (!isObject(value.scenarios) || !Object.keys(value.scenarios).length ||
        typeof value.reference_sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(value.reference_sha256) ||
        typeof value.guideline_version !== 'string' ||
        Object.entries(value.scenarios).some(([key, scenario]) =>
          !models.some(([model]) => model === key) || !isObject(scenario) ||
          !isObject(scenario.overall) || !isObject(scenario.slices) || !isObject(scenario.coverage))) {
        throw new Error('Choose an evaluation score or report JSON file.')
      }
      setImported(value)
      setImportError('')
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Unable to read this report.')
    }
  }

  function showMetric(title: string, scenario: JsonObject, value: unknown) {
    setProvenance({ title, data: {
      metric: value, guideline_version: data.guideline_version,
      reference_sha256: data.reference_sha256, model_revisions: scenario.model_revisions,
      recordings: scenario.coverage,
    } })
  }

  return <div className="page aux-page">
    <PageHeader kicker="PoC scorecard" title="Evaluation">
      <Toggle label="Evaluation dataset" value={dataset} options={['NSC eval set', 'MNSC test', 'Pilot']} onChange={setDataset} />
      <button className="aux-button aux-primary" onClick={() => input.current?.click()} type="button">
        <FileUp size={17} /> Open report
      </button>
      <input ref={input} type="file" accept=".json,application/json" hidden onChange={loadReport} />
    </PageHeader>
    {importError && <p className="aux-error" role="alert">{importError}</p>}
    <div className="aux-stats">
      <MetricCard label="cpWER, ensemble" value={percent(object(overall.cpwer).rate)}
        info="Word error rate after matching each reference speaker to the best transcript speaker. Lower is better.">
        Target: {numeric(firstGate.target) === null ? '10%' : percent(firstGate.target)} lower than the best single model
      </MetricCard>
      <MetricCard label="DER" value={percent(object(overall.der).rate)}
        info="Diarization error rate: the share of time labelled with the wrong speaker, missed, or marked as speech when silent.">
        Baseline set in week 4, then no regression
      </MetricCard>
      <MetricCard label="Invented words" value={unsupported || (coverage.length &&
        ensemble.speaker_recordings_complete && coverage.every(item => item.provenance_complete) ? 0 : '—')}>
        Target: 0 words outside every candidate
      </MetricCard>
      <MetricCard label="Speed" value={speed === null ? '—' : `${speed.toFixed(2)}×`}>
        Target: 1 h of audio in 1 h or less
      </MetricCard>
    </div>
    <div className="aux-main-grid">
      {dataset === 'Pilot' ? <Panel label="Pilot evidence">
        <div className="aux-pilot">
          {gates.slice(4).map(([key, title]) => {
            const item = object(criteria[key])
            return <div key={key}><strong>{title}</strong><p>{typeof item.detail === 'string' ? item.detail : 'Evidence pending'}</p></div>
          })}
        </div>
      </Panel> : <Panel label="Models" tools={<span className="aux-muted">{dataset === 'NSC eval set' ? 'cpWER by slice. Lower is better.' : 'Utterance error rates. Lower is better.'}</span>}>
        <div className="aux-scroll">
          <table className="aux-table aux-score-table">
            <thead><tr><th>Model</th>{dataset === 'NSC eval set'
              ? slices.map(slice => <th key={slice.id}>{slice.label}</th>)
              : <><th>WER</th><th>CER</th></>}<th>GPU mem</th>
              <th><span className="label-row">Published<Info topic="published scores">
                Error rates the model authors report. Hatched cells are placeholders: the model cards could not be fetched on this offline build.</Info></span></th></tr></thead>
            <tbody>{rows.map(([key, name, source]) => {
              const scenario = object(scenarios[key])
              const measuredSlices = object(scenario.slices)
              const mnsc = object(measuredSlices['mnsc-utterance'])
              const memory = Object.values(object(scenario.coverage)).reduce<number>((maximum, item) =>
                Math.max(maximum, numeric(object(item).peak_worker_gpu_bytes) ?? 0), 0)
              return <tr className={key === 'ensemble' ? 'aux-ensemble' : undefined} key={key}>
                <td><strong>{name}</strong><small>{source}</small></td>
                {dataset === 'NSC eval set'
                  ? slices.map(slice => {
                    const metric = object(measuredSlices[slice.id]).cpwer
                    return <td key={slice.id}>{scoreCell(metric, () => showMetric(`${name} · ${slice.label}`, scenario, metric))}</td>
                  })
                  : ['wer', 'cer'].map(key => <td key={key}>{scoreCell(mnsc[key], () => showMetric(
                    `${name} · ${key.toUpperCase()}`, scenario, mnsc[key]))}</td>)}
                <td>{memory ? `${(memory / 1024 ** 3).toFixed(1)} GiB` : '—'}</td>
                <td>{singleModels.has(key) ? <Placeholder>model card</Placeholder> : <span className="aux-muted">n/a</span>}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
        {!hasScores ? <div className="aux-empty aux-empty-art">
          <ChartIllustration />
          <div>
            <strong className="label-row">No runs yet<Info topic="evaluation runs">
              Results fill in after the first run. Every number links to its run, the model commit and the eval-set version.</Info></strong>
            <p>Run the baseline on the GPU worker, then open its report.</p>
            <details><summary>Baseline command</summary>
              <code>python -m evaluation run reference.jsonl runs --scenario meralion --scenario polyglot --scenario whisper</code>
            </details>
          </div>
        </div> : <div className="aux-table-footer">Reference SHA-256 <code>{typeof data.reference_sha256 === 'string' ? data.reference_sha256 : '—'}</code></div>}
      </Panel>}
      <Panel label="Go / no-go" tools={data.decision === 'go' ? <Pill tone="green">Go</Pill>
        : data.decision === 'no-go' ? <Pill tone="red">No-go</Pill> : undefined}>
        <ul className="aux-gates">{gates.map(([key, title]) => {
          const gate = object(criteria[key])
          const status = gate.status === 'pass' ? 'Pass' : gate.status === 'fail' ? 'Fail'
            : !hasScores ? pilotGates.has(key) ? 'Pilot' : 'Not run' : 'Pending'
          return <li key={key} title={typeof gate.detail === 'string' ? gate.detail : undefined}>
            <b>{key}</b><span>{title}</span>
            {status === 'Pass' || status === 'Fail' ? <Pill tone={status === 'Pass' ? 'green' : 'red'}>{status}</Pill>
              : <em>{status}</em>}
          </li>
        })}</ul>
      </Panel>
    </div>
    {dataset === 'NSC eval set' && <div className="aux-main-grid">
      <Panel label="Eval set v1" tools={<span className="aux-muted">120 NSC items, plus MNSC test splits</span>}>
        <div className="aux-slices">
          <div className="aux-slice-bar" aria-label="Planned recordings by evaluation slice">
            {slices.map(slice => <div key={slice.id} style={{ flex: slice.population, background: slice.color }}
              title={`${slice.label} · ${slice.population}`}>{slice.population}</div>)}
          </div>
          <ul>{slices.map(slice => <li key={slice.id}><span style={{ background: slice.color }} />{slice.source}</li>)}</ul>
        </div>
      </Panel>
      <div className="aux-dark">
        <p className="aux-micro">Week-6 gate</p>
        <strong>If the ensemble isn’t 10% better, drop it.</strong>
        <p>Keep the best single model and the aligner, and put the time into review and fine-tuning instead.</p>
      </div>
    </div>}
    {provenance && <Modal title={provenance.title} onClose={() => setProvenance(undefined)}>
      <pre className="aux-json">{JSON.stringify(provenance.data, null, 2)}</pre>
    </Modal>}
  </div>
}

type ChangeType = 'Speaker' | 'Code-switch' | 'Spelling' | 'Word' | 'Timing' | 'Resolved'
const typeTone = { Speaker: 'amber', 'Code-switch': 'blue', Spelling: 'muted', Word: 'amber', Timing: 'muted', Resolved: 'green' } as const

/** Splits the corrected text into the unchanged start, the changed middle and the unchanged end. */
function changedSpan(before = '', after = '') {
  const a = tokens(before)
  const b = tokens(after)
  let first = 0
  while (first < a.length && first < b.length && a[first] === b[first]) first++
  let tail = 0
  while (tail < a.length - first && tail < b.length - first && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  return {
    removed: a.slice(first, a.length - tail).join(' '),
    parts: [b.slice(0, first).join(' '), b.slice(first, b.length - tail).join(' '), b.slice(b.length - tail).join(' ')],
  }
}

function changeType(change: Edit): ChangeType {
  if (speakerActions.has(change.action) || change.before.speaker !== change.after.speaker) return 'Speaker'
  if (change.before.text !== change.after.text) {
    const { removed, parts: [, added] } = changedSpan(change.before.text, change.after.text)
    if (han.test(added) && !han.test(removed)) return 'Code-switch'
    if (squash(removed) === squash(added) || tokens(`${removed} ${added}`).map(squash).every(word => particles.test(word))) return 'Spelling'
    return 'Word'
  }
  if (change.before.start !== change.after.start || change.before.end !== change.after.end) return 'Timing'
  return 'Resolved'
}

const initials = (name: string) => name.split(/[\s._-]+/).filter(Boolean).map(part => part[0]).join('').slice(0, 2).toUpperCase()

export function Training({ changes, canEdit, onExport, onOpen, recordings }: {
  changes: Edit[]
  canEdit: boolean
  onExport: (params: URLSearchParams) => Promise<void>
  onOpen: (id: string) => void
  recordings: RecordingSummary[]
}) {
  const [filter, setFilter] = useState<'All' | 'Words' | 'Speakers'>('All')
  const [guidelineOnly, setGuidelineOnly] = useState(true)
  const [excludeOverlap, setExcludeOverlap] = useState(true)
  const [includeCandidates, setIncludeCandidates] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const [downloaded, setDownloaded] = useState(false)
  const [showGuideline, setShowGuideline] = useState(false)
  const [playing, setPlaying] = useState<string>()
  const clip = useRef<HTMLAudioElement | null>(null)
  const reviewed = recordings.filter(recording => recording.status === 'reviewed')
  const reviewedSeconds = reviewed.reduce((total, recording) => total + recording.duration, 0)
  const latest = new Map<string, Edit>()
  const availableAudio = new Set(recordings.filter(recording => recording.audio_ready).map(recording => recording.id))
  for (const change of changes) {
    const previous = latest.get(change.segment_id)
    if (!previous || previous.version < change.version) latest.set(change.segment_id, change)
  }
  const corrections = [...latest.values()].sort((left, right) => right.created_at.localeCompare(left.created_at))
  const eligible = corrections.filter(change =>
    availableAudio.has(change.recording_id) && !!change.after.text &&
    (!change.after.flags.length || change.after.resolved) &&
    (!guidelineOnly || change.guideline_version === guidelineVersion) &&
    (!excludeOverlap || (!change.after.flags.some(flag => flag.toLowerCase().includes('overlap')) &&
      !change.after.words.some(word => word.overlap))))
  const correctedSeconds = eligible.reduce((total, change) => total + change.after.end - change.after.start, 0)
  const readiness = Math.min(1, correctedSeconds / 3600 / fineTuneGoalHours)
  const typed = corrections.map(change => [change, changeType(change)] as const)
  const breakdown = Object.entries(typed.reduce<Record<string, number>>((counts, [, type]) =>
    ({ ...counts, [type]: (counts[type] ?? 0) + 1 }), {})).sort(([, a], [, b]) => b - a)
  const visible = typed.filter(([, type]) => filter === 'All' || (filter === 'Speakers') === (type === 'Speaker'))

  useEffect(() => () => clip.current?.pause(), [])

  function playClip(change: Edit) {
    const url = audioUrl(change.recording_id)
    if (!url) return
    const audio = clip.current ??= new Audio()
    if (playing === change.id) {
      audio.pause()
      setPlaying(undefined)
      return
    }
    const { start, end } = change.after
    const begin = () => {
      audio.currentTime = start
      void audio.play().then(() => setPlaying(change.id)).catch(() => setPlaying(undefined))
    }
    audio.ontimeupdate = () => { if (audio.currentTime >= end) { audio.pause(); setPlaying(undefined) } }
    audio.onended = () => setPlaying(undefined)
    if (!audio.src.endsWith(url)) {
      audio.src = url
      audio.addEventListener('loadedmetadata', begin, { once: true })
    } else {
      begin()
    }
  }

  async function download() {
    setExporting(true)
    setExportError('')
    setDownloaded(false)
    const params = new URLSearchParams({
      guideline: String(guidelineOnly), exclude_overlap: String(excludeOverlap), candidates: String(includeCandidates),
    })
    try {
      await onExport(params)
      setDownloaded(true)
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Unable to export the manifest.')
    } finally {
      setExporting(false)
    }
  }

  return <div className="page aux-page">
    <PageHeader kicker="Voice sample bank" title="Training data">
      <button className="aux-button" type="button" onClick={() => setShowGuideline(true)}><BookOpen size={17} /> Transcription guideline</button>
    </PageHeader>
    <div className="aux-stats aux-stats-3">
      <MetricCard label="Reviewed audio" value={fmtTime(reviewedSeconds)}>
        From {reviewed.length} reviewed {reviewed.length === 1 ? 'recording' : 'recordings'}
      </MetricCard>
      <MetricCard label="Corrections" value={corrections.length}>
        {breakdown.length ? breakdown.map(([type, count]) => `${count} ${type.toLowerCase()}`).join(' · ') : 'None yet'}
      </MetricCard>
      <div className="aux-stat">
        <p className="aux-micro label-row">Fine-tune readiness<Info topic="fine-tune readiness">
          Corrected speech that matches the export settings, against the hours needed before the first fine-tune.</Info></p>
        <div className="aux-meter" role="meter" aria-label="Fine-tune readiness" aria-valuemin={0} aria-valuemax={fineTuneGoalHours}
          aria-valuenow={Number((correctedSeconds / 3600).toFixed(2))}><span style={{ width: `${Math.max(readiness * 100, correctedSeconds ? 1.2 : 0)}%` }} /></div>
        <p>{fmtTime(correctedSeconds)} of a {fineTuneGoalHours} h goal · {eligible.length} {eligible.length === 1 ? 'segment' : 'segments'} ready</p>
      </div>
    </div>
    <div className="aux-main-grid">
      <Panel label="Corrections" tools={<Toggle label="Correction type" value={filter}
        options={['All', 'Words', 'Speakers']} onChange={setFilter} />}>
        {visible.length ? <div className="aux-scroll aux-changes">
          <table className="aux-table">
            <thead><tr><th>Clip</th><th>Models heard</th><th>Corrected to</th><th>Type</th><th>By</th></tr></thead>
            <tbody>{visible.map(([change, type]) => {
              const { parts: [start, middle, end] } = changedSpan(change.before.text, change.after.text)
              const canPlay = availableAudio.has(change.recording_id) && !!audioUrl(change.recording_id)
              return <tr key={change.id}>
                <td><div className="aux-clip-cell">
                  <button type="button" className="aux-play" disabled={!canPlay} onClick={() => playClip(change)}
                    aria-label={`${playing === change.id ? 'Stop' : 'Play'} clip from ${change.recording_name} at ${fmtTime(change.after.start, true)}`}>
                    {playing === change.id ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}</button>
                  <div><button type="button" className="aux-clip" onClick={() => onOpen(change.recording_id)}>{change.recording_name}</button>
                    <small className="mono">{fmtTime(change.after.start, true)} · {change.after.speaker_name || change.after.speaker}</small></div>
                </div></td>
                <td>{type === 'Speaker' ? <span className="aux-muted">{change.before.text || '—'}</span>
                  : <del className="aux-before">{change.before.text || '—'}</del>}</td>
                <td>{type === 'Speaker'
                  ? <>Moved from {change.before.speaker_name || change.before.speaker} to <mark>{change.after.speaker_name || change.after.speaker}</mark></>
                  : <>{start} {middle && <mark>{middle}</mark>} {end}</>}</td>
                <td><Pill tone={typeTone[type]}>{type}</Pill></td>
                <td title={`${change.editor} · ${formattedDate(change.created_at)}`}><span className="aux-by">{initials(change.editor)}</span>
                  <small className="mono">v{change.guideline_version}</small></td>
              </tr>
            })}</tbody>
          </table>
        </div> : <div className="aux-empty"><strong>{changes.length ? 'No matching corrections' : 'No corrections yet'}</strong>
          <p>{changes.length ? 'Select another correction type.' : 'Saved transcript edits appear here with their version and editor.'}</p></div>}
      </Panel>
      <div className="aux-side">
        <Panel label="Export manifest">
          <div className="aux-export">
            <p className="aux-micro">Format</p><Pill>JSONL</Pill>
            <label><input type="checkbox" checked={guidelineOnly} onChange={event => setGuidelineOnly(event.currentTarget.checked)} /> Guideline v{guidelineVersion} only</label>
            <label><input type="checkbox" checked={excludeOverlap} onChange={event => setExcludeOverlap(event.currentTarget.checked)} /> Leave out overlapped speech</label>
            <label><input type="checkbox" checked={includeCandidates} onChange={event => setIncludeCandidates(event.currentTarget.checked)} /> Include all model outputs</label>
            <button type="button" className="aux-button aux-primary" disabled={!canEdit || !eligible.length || exporting} onClick={download}>
              <Download size={17} /> {exporting ? 'Exporting…' : `Export ${eligible.length} ${eligible.length === 1 ? 'segment' : 'segments'}`}
            </button>
            <p className="aux-muted">Every export is written to the audit log.</p>
            {exportError && <p className="aux-error" role="alert">{exportError}</p>}
            {downloaded && <p role="status">Manifest downloaded.</p>}
          </div>
        </Panel>
        <div className="aux-dark">
          <p className="aux-micro">Fine-tune runs</p>
          <strong>None yet</strong>
          <p>A new model replaces the current one only if its error rate on the gold set goes down.</p>
        </div>
      </div>
    </div>
    {showGuideline && <Modal title={`Transcription guideline v${guidelineVersion}`} onClose={() => setShowGuideline(false)}>
      <ul className="aux-guideline">
        <li>Use <b>lah</b>, <b>leh</b>, <b>lor</b>, <b>meh</b>, <b>hor</b>, <b>sia</b>, and <b>ah</b> for discourse particles.</li>
        <li>Write Mandarin in Hanzi and other code-switched words in their usual script.</li>
        <li>Keep intelligible fillers, repeated words, and complete false-start words. Follow NSC conventions for partial speech.</li>
        <li>Preserve punctuation and case in the corrected transcript.</li>
      </ul>
    </Modal>}
  </div>
}

export function AuditLog({ events }: { events: AuditEvent[] }) {
  const [query, setQuery] = useState('')
  const [action, setAction] = useState('')
  const [selected, setSelected] = useState<AuditEvent>()
  const actions = [...new Set(events.map(event => event.action))].sort()
  const term = query.trim().toLowerCase()
  const filtered = events.filter(event => (!action || event.action === action) &&
    [event.actor, event.action, event.object_id].some(value => value.toLowerCase().includes(term)))
  return <div className="page aux-page">
    <PageHeader kicker="Admin" title="Audit log" />
    <Panel label="Activity" tools={<div className="aux-controls">
      <label className="aux-search"><Search size={15} /><input type="search" aria-label="Search audit log"
        placeholder="Search activity" value={query} onChange={event => setQuery(event.currentTarget.value)} /></label>
      <select className="aux-select" aria-label="Filter action" value={action} onChange={event => setAction(event.currentTarget.value)}>
        <option value="">All actions</option>{actions.map(value => <option key={value}>{value}</option>)}
      </select>
    </div>}>
      {filtered.length ? <div className="aux-scroll"><table className="aux-table">
        <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Object</th><th>Details</th></tr></thead>
        <tbody>{filtered.map(event => <tr key={event.id}>
          <td><time dateTime={event.timestamp}>{formattedDate(event.timestamp)}</time></td>
          <td>{event.actor}</td><td><Pill>{event.action.replaceAll('_', ' ')}</Pill></td>
          <td><code>{event.object_id}</code></td>
          <td><button type="button" className="aux-metric-button" onClick={() => setSelected(event)}>View</button></td>
        </tr>)}</tbody>
      </table></div> : <div className="aux-empty">
        <strong>{events.length ? 'No matching events' : 'No audit events'}</strong>
        {events.length > 0 && <p>Change the action or search filter.</p>}
      </div>}
    </Panel>
    {selected && <Modal title="Audit event" onClose={() => setSelected(undefined)}>
      <p className="aux-modal-line">{selected.actor} · {formattedDate(selected.timestamp)}</p>
      <pre className="aux-json">{JSON.stringify(selected.detail, null, 2)}</pre>
    </Modal>}
  </div>
}
