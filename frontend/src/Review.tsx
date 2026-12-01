import { Fragment, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Download, Ellipsis, History, Pause, Pencil, Play, Search } from 'lucide-react'
import WaveSurfer from 'wavesurfer.js'
import Regions from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { audioUrl, demo, download, request } from './client'
import { fmtTime, formattedDate, modelNames, type Edit, type Recording, type Segment, type Turn, type Word } from './types'
import { cssColor, Info, Modal, Panel, Pill, useResolvedTheme } from './ui'

const colors = ['#3587dc', '#d65423', '#159771', '#8853c7', '#9a6505', '#c3397c']
const backgrounds = ['#dceafb', '#fbe3d6', '#daefe8', '#ede3f9', '#f8efd6', '#f8e4ee']
const exportFormats = ['txt', 'docx', 'srt', 'json'] as const
const counts = ['no', 'one', 'two', 'three', 'four', 'five', 'six']
const han = /\p{Script=Han}/u

function speakerColor(index: number) {
  return {
    '--speaker': colors[index % colors.length],
    '--speaker-wash': backgrounds[index % backgrounds.length],
  } as CSSProperties
}

function initials(name: string, index: number) {
  return /^Speaker [A-Z]$/.test(name) ? name.at(-1) : String.fromCharCode(65 + index % 26)
}

/* International Code of Signals colours and the flags for A to J, drawn on a 30 x 22 field. */
const ics = { w: '#f7f6f1', b: '#1c4f9c', r: '#c8281e', y: '#f4c300', k: '#151515' }
const swallowtail = '0,0 30,0 22,11 30,22 0,22'
const signalFlags: Record<string, { outline?: string; parts: [string, keyof typeof ics][] }> = {
  A: { outline: swallowtail, parts: [['0,0 13,0 13,22 0,22', 'w'], ['13,0 30,0 22,11 30,22 13,22', 'b']] },
  B: { outline: swallowtail, parts: [[swallowtail, 'r']] },
  C: { parts: [['0,0 30,0 30,4.4 0,4.4', 'b'], ['0,4.4 30,4.4 30,8.8 0,8.8', 'w'], ['0,8.8 30,8.8 30,13.2 0,13.2', 'r'],
    ['0,13.2 30,13.2 30,17.6 0,17.6', 'w'], ['0,17.6 30,17.6 30,22 0,22', 'b']] },
  D: { parts: [['0,0 30,0 30,5.5 0,5.5', 'y'], ['0,5.5 30,5.5 30,16.5 0,16.5', 'b'], ['0,16.5 30,16.5 30,22 0,22', 'y']] },
  E: { parts: [['0,0 30,0 30,11 0,11', 'b'], ['0,11 30,11 30,22 0,22', 'r']] },
  F: { parts: [['0,0 30,0 30,22 0,22', 'w'], ['15,0 30,11 15,22 0,11', 'r']] },
  G: { parts: [0, 1, 2, 3, 4, 5].map((stripe): [string, keyof typeof ics] => [`${stripe * 5},0 ${stripe * 5 + 5},0 ${stripe * 5 + 5},22 ${stripe * 5},22`, stripe % 2 ? 'b' : 'y']) },
  H: { parts: [['0,0 15,0 15,22 0,22', 'w'], ['15,0 30,0 30,22 15,22', 'r']] },
  I: { parts: [['0,0 30,0 30,22 0,22', 'y']] },
  J: { parts: [['0,0 30,0 30,7.33 0,7.33', 'b'], ['0,7.33 30,7.33 30,14.67 0,14.67', 'w'], ['0,14.67 30,14.67 30,22 0,22', 'b']] },
}

/** A speaker's mark: their letter's signal flag over a bar in their lane colour, or a lettered badge past J. */
function SpeakerMark({ name, index, small = false }: { name: string; index: number; small?: boolean }) {
  const letter = initials(name, index) ?? '?'
  const flag = signalFlags[letter]
  if (!flag) return <span className={`speaker-avatar ${small ? 'small' : ''}`} style={speakerColor(index)} title={name}>{letter}</span>
  return <span className={`speaker-flag ${small ? 'small' : ''}`} style={speakerColor(index)} title={`${name} · signal flag ${letter}`} role="img" aria-label={name}>
    <svg viewBox="-1 -1 32 24" aria-hidden="true">
      {flag.parts.map(([points, colour], part) => <polygon key={part} points={points} fill={ics[colour]} />)}
      {letter === 'I' && <circle cx="15" cy="11" r="5.5" fill={ics.k} />}
      <polygon points={flag.outline ?? '0,0 30,0 30,22 0,22'} fill="none" stroke="#0e223366" strokeWidth=".9" />
    </svg>
  </span>
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const tokens = (text: string) => text.trim().split(/\s+/).filter(Boolean)
const compose = (...parts: string[]) => parts.filter(Boolean).join(' ')

function joinWords(words: Word[]) {
  return words.map((word, index) => (index > 0 && !word.join_left ? ' ' : '') + word.text).join('')
}

type Option = { phrase: string; models: string[] }
type FlagSpan = {
  before: string
  after: string
  current: string
  options: Option[]
  /** Token range of the disputed phrase in the current text, as [first, end). */
  range: [number, number]
}

/** Narrows a flagged segment to the phrase the models dispute, so reviewers compare only what differs. */
function flagSpan(segment: Segment): FlagSpan {
  const texts = [segment.text, ...segment.candidates.map(candidate => candidate.text)].map(tokens)
  const base = texts[0]
  const shortest = Math.min(...texts.map(text => text.length))
  let first = 0
  while (first < shortest && texts.every(text => text[first] === base[first])) first++
  let tail = 0
  while (tail < shortest - first && texts.every(text => text[text.length - 1 - tail] === base[base.length - 1 - tail])) tail++
  const identical = texts.every(text => text.length === first + tail)
  const flagged = segment.words.flatMap((word, index) => word.flagged || word.overlap ? [index] : [])
  if (flagged.length && segment.words.length === base.length) {
    // Widen the span to cover the words the pipeline flagged, so the phrase reads naturally.
    first = identical ? flagged[0] : Math.min(first, flagged[0])
    tail = identical ? base.length - 1 - flagged.at(-1)! : Math.min(tail, base.length - 1 - flagged.at(-1)!)
  } else if (identical) {
    first = 0
    tail = 0
  }
  const middle = (text: string[]) => text.slice(first, text.length - tail).join(' ')
  const current = middle(base)
  const groups = new Map<string, string[]>()
  for (const candidate of segment.candidates) {
    const phrase = middle(tokens(candidate.text))
    groups.set(phrase, [...groups.get(phrase) ?? [], modelNames[candidate.model_id] ?? candidate.model_id])
  }
  if (!groups.has(current)) groups.set(current, [])
  const options = [...groups].map(([phrase, models]) => ({ phrase, models }))
    .sort((left, right) => right.models.length - left.models.length || Number(right.phrase === current) - Number(left.phrase === current))
  return {
    before: base.slice(0, first).join(' '), after: base.slice(base.length - tail).join(' '),
    current, options, range: [first, base.length - tail],
  }
}

function describeFlag(segment: Segment, span: FlagSpan): [string, 'amber' | 'blue' | 'red'] {
  if (segment.flags.includes('overlap')) return ['Overlapping speech', 'amber']
  if (span.options.some(option => han.test(option.phrase))) return ['Code-switch', 'blue']
  if (segment.flags.includes('unsure')) return ['SEA-LION unsure', 'red']
  if (segment.flags.includes('disagreement')) return ['Models disagree', 'amber']
  if (segment.flags.includes('alignment')) return ['Check word timing', 'amber']
  if (segment.flags.includes('speaker')) return ['Check speaker', 'amber']
  return ['Second listen', 'amber']
}

/** Ticks for the draft-mark ruler: a round interval that gives about six to eight labelled marks. */
function draftMarks(duration: number) {
  const step = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find(value => duration / value <= 8) ?? 7200
  const marks: { at: number; major: boolean }[] = []
  for (let at = 0; at <= duration + 1e-6; at += step / 4) marks.push({ at, major: Math.round(at / step * 4) % 4 === 0 })
  return marks
}

function AudioPanel({ row, speakers, position, playing, speed, onSpeed, onToggle, onSeek, onTime, playerRef, report }: {
  row: Recording
  speakers: [string, string][]
  position: number
  playing: boolean
  speed: number
  onSpeed: (rate: number) => void
  onToggle: () => void
  onSeek: (time: number, play?: boolean) => void
  onTime: (time: number) => void
  playerRef: React.RefObject<WaveSurfer | null>
  report: (message: string) => void
}) {
  const current = row.segments.find(s => s.start <= position && position < s.end)
  const turns: Turn[] = row.revision || !row.diarization.exclusive?.length ? row.segments : row.diarization.exclusive
  const total = row.duration || 1
  const talk = (label: string) => turns.filter(turn => turn.speaker === label).reduce((sum, turn) => sum + turn.end - turn.start, 0)
  return <Panel label="Audio" className="audio-panel" tools={
    <div className="segmented speed-pick" aria-label="Playback speed">
      {[1, 1.25, 1.5].map(rate => <button key={rate} aria-pressed={speed === rate} onClick={() => onSpeed(rate)}>{rate}×</button>)}
    </div>
  }>
    <div className="audio-content">
      <div className="audio-controls">
        <button className="play-main raised primary" onClick={onToggle} disabled={!row.audio_ready || !audioUrl(row.id)}
          aria-label={playing ? 'Pause recording' : 'Play recording'}>{playing ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}</button>
        <div className="time-readout"><strong>{fmtTime(position, true)}</strong> <span>/ {fmtTime(row.duration, true)}</span></div>
        {current && <span className="muted">{current.speaker_name}</span>}
        {!audioUrl(row.id) && <span className="muted">Sample timeline</span>}
      </div>
      <div className="audio-grid">
        <span />
        <Wave row={row} position={position} playerRef={playerRef} onSeek={onSeek} onTime={onTime} report={report} />
        <div className="mobile-times" aria-hidden="true"><span>{fmtTime(position, true)}</span><span>{fmtTime(row.duration)}</span></div>
        <span />
        <div className="draft-ruler" aria-hidden="true">{draftMarks(row.duration).map(({ at, major }) => {
          const left = at / total * 100
          return <Fragment key={at}><i className={major ? 'major' : undefined} style={{ left: `${left}%` }} />
            {major && <span className={left > 92 ? 'end' : undefined} style={{ left: `${left}%` }}>{fmtTime(at)}</span>}</Fragment>
        })}</div>
        {speakers.map(([label, name], index) => {
          const ranges = turns.filter(turn => turn.speaker === label)
          return <Fragment key={label}>
            <SpeakerMark name={name} index={index} small />
            <div className="lane" style={speakerColor(index)} aria-label={`${name} timeline`}>
              {ranges.map((turn, i) => <button className="lane-block" key={i} style={{
                left: `${turn.start / total * 100}%`, width: `${Math.max((turn.end - turn.start) / total * 100, .4)}%`,
              }} onClick={() => onSeek(turn.start, true)} title={`${name} · ${fmtTime(turn.start, true)}`}
              aria-label={`Play ${name} from ${fmtTime(turn.start, true)}`} />)}
              <span className="lane-playhead" style={{ left: `${position / total * 100}%` }} />
            </div>
          </Fragment>
        })}
      </div>
      <div className="lane-legend">
        {speakers.map(([label, name], i) => <span key={label} style={speakerColor(i)}><i />{name} · {fmtTime(talk(label))}</span>)}
        <span className="playhead-key"><i />Playhead</span>
      </div>
    </div>
  </Panel>
}

function Wave({ row, position, onSeek, onTime, playerRef, report }: {
  row: Recording
  position: number
  onSeek: (time: number, play?: boolean) => void
  /** Follows playback. It must not seek: WaveSurfer.setTime emits timeupdate synchronously, so seeking here recurses. */
  onTime: (time: number) => void
  playerRef: React.RefObject<WaveSurfer | null>
  report: (message: string) => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const regions = useRef<Regions | null>(null)
  const update = useRef(onTime)
  const error = useRef(report)
  const at = useRef(position)
  const [ready, setReady] = useState(false)
  const theme = useResolvedTheme()
  update.current = onTime
  error.current = report
  at.current = position
  const url = row.audio_ready ? audioUrl(row.id) : undefined
  const audioDuration = row.duration
  const peaks = useRef(row.peaks)
  peaks.current = row.peaks

  useEffect(() => {
    if (!container.current || !url || !audioDuration) return
    const plugin = Regions.create()
    const wave = WaveSurfer.create({
      container: container.current, url, peaks: peaks.current.length ? [peaks.current] : undefined,
      duration: audioDuration, height: 72, barWidth: 4, barGap: 2, barRadius: 3,
      waveColor: cssColor('--wave'), progressColor: cssColor('--wave-progress'), cursorColor: cssColor('--accent'), cursorWidth: 2,
      normalize: true, plugins: [plugin],
    })
    playerRef.current = wave
    regions.current = plugin
    const subscriptions = [
      wave.on('timeupdate', (time) => update.current(time)),
      // The review may open part-way through, so move the cursor to where the readout already is.
      wave.on('ready', () => {
        if (at.current) wave.setTime(at.current)
        setReady(true)
      }),
      wave.on('error', () => error.current('Audio could not load. Reopen the recording to try again.')),
    ]
    return () => {
      setReady(false)
      subscriptions.forEach(unsubscribe => unsubscribe())
      regions.current = null
      playerRef.current = null
      wave.destroy()
    }
  }, [url, audioDuration, playerRef])

  useEffect(() => {
    playerRef.current?.setOptions({ waveColor: cssColor('--wave'), progressColor: cssColor('--wave-progress'), cursorColor: cssColor('--accent') })
  }, [theme, playerRef])

  useEffect(() => {
    // Regions need the media duration to place themselves, so wait until the audio is ready.
    if (!regions.current || !ready) return
    regions.current.clearRegions()
    for (const segment of row.segments.filter(s => s.flags.length && !s.resolved)) {
      regions.current.addRegion({ start: segment.start, end: segment.end, color: '#f2b2003d', drag: false, resize: false })
    }
  }, [row.segments, ready])

  if (url) return <div key="wave-audio" className="wave" ref={container} />
  const values = row.peaks
  const bars = values.filter((_, index) => index % Math.max(1, Math.ceil(values.length / 112)) === 0)
  return <button key="wave-sample" className="wave wave-sample" aria-label="Seek waveform"
    onClick={event => {
      const bounds = event.currentTarget.getBoundingClientRect()
      if (event.detail > 0) onSeek((event.clientX - bounds.left) / bounds.width * row.duration)
      else onSeek(0)
    }}>
    {bars.map((n, index) => <i key={index} style={{
      height: `${4 + n * 64}px`, background: index / bars.length <= position / row.duration ? 'var(--wave-progress)' : 'var(--wave)',
    }} />)}
    <span className="wave-playhead" style={{ left: `${position / (row.duration || 1) * 100}%` }} />
  </button>
}

function Utterance({ segment, open, active, onFlag, onSeek }: {
  segment: Segment
  open: boolean
  active: boolean
  onFlag: (start: number) => void
  onSeek: (start: number) => void
}) {
  const { words } = segment
  if (!words.length) {
    return <p className="utterance">{open
      ? <button className={`word flag-phrase ${active ? 'is-active' : ''}`} onClick={() => onFlag(segment.start)}>{segment.text || 'Review omitted speech'}</button>
      : segment.text}</p>
  }
  let inside = (_: Word, __: number) => false
  if (open) {
    const [first, end] = flagSpan(segment).range
    const aligned = words.length === tokens(segment.text).length
    const marked = words.some(word => word.flagged || word.overlap)
    inside = aligned && end > first ? (_, index) => index >= first && index < end
      : marked ? word => word.flagged || word.overlap : () => true
  }
  const runs: { flagged: boolean; first: number; words: Word[] }[] = []
  words.forEach((word, index) => {
    const flagged = inside(word, index)
    const last = runs.at(-1)
    if (last && last.flagged === flagged && flagged) last.words.push(word)
    else runs.push({ flagged, first: index, words: [word] })
  })
  return <p className="utterance">{runs.map(run => {
    const space = run.first > 0 && !run.words[0].join_left ? ' ' : ''
    if (run.flagged) {
      return <Fragment key={run.first}>{space}<button className={`word flag-phrase ${active ? 'is-active' : ''}`}
        onClick={() => onFlag(run.words[0].start)} title="Review this phrase">{joinWords(run.words)}</button></Fragment>
    }
    const [word] = run.words
    return <Fragment key={run.first}>{space}<button className="word" onClick={() => onSeek(word.start)}
      title={`Play from ${fmtTime(word.start, true)}`}>{word.text}</button></Fragment>
  })}</p>
}

export function Review({ row, canEdit, search, onChange, notify, toolbar, inspectorOpen, onShowInspector }: {
  row: Recording
  canEdit: boolean
  search: string
  onChange: (updated: Recording) => void
  notify: (message: string) => void
  toolbar: HTMLElement | null
  inspectorOpen: boolean
  onShowInspector: () => void
}) {
  const [tab, setTab] = useState<'review' | 'pipeline'>('review')
  const [activeId, setActiveId] = useState<string | undefined>(row.segments.find(s => s.flags.length && !s.resolved)?.id)
  const [position, setPosition] = useState(demo ? (row.segments[1]?.start ?? 0) : 0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [choice, setChoice] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [modal, setModal] = useState<'edit' | 'speakers' | 'history' | null>(null)
  const [menu, setMenu] = useState<'export' | 'more' | null>(null)
  const [edits, setEdits] = useState<Edit[] | null>(null)
  const [editTarget, setEditTarget] = useState<Segment | null>(null)
  const [source, setSource] = useState('')
  const [speakerOperation, setSpeakerOperation] = useState('rename')
  const [splitSegment, setSplitSegment] = useState('')
  const player = useRef<WaveSurfer | null>(null)
  const positionRef = useRef(position)
  const speakers = Object.entries(row.speakers)
  const flags = row.segments.filter(s => s.flags.length && !s.resolved)
  const active = flags.find(s => s.id === activeId) || flags[0]
  const currentFlag = active ? flags.indexOf(active) : -1
  const span = active ? flagSpan(active) : null
  const selected = choice ?? span?.current ?? ''
  const answer = typed.trim() || selected
  const previous = active ? row.segments[row.segments.indexOf(active) - 1] : undefined
  const segments = search.trim() ? row.segments.filter(s =>
    `${s.text} ${s.speaker_name}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) : row.segments
  const canComplete = canEdit && !busy && flags.length === 0 && row.status !== 'reviewed'

  function updateTime(value: number) {
    positionRef.current = value
    setPosition(value)
    setPlaying(player.current?.isPlaying() ?? false)
  }

  function seek(value: number, play = false) {
    const time = Math.max(0, Math.min(value, row.duration))
    player.current?.setTime(time)
    updateTime(time)
    if (play) player.current?.play().then(() => setPlaying(true)).catch(() => notify('Playback could not start'))
  }

  function playPause() {
    if (!player.current) return
    if (player.current.isPlaying()) {
      player.current.pause()
      setPlaying(false)
    } else {
      player.current.play(positionRef.current).then(() => setPlaying(true)).catch(() => notify('Playback could not start'))
    }
  }

  function focusFlag(segment: Segment, start = segment.start, play = false) {
    if (!inspectorOpen) onShowInspector()
    setActiveId(segment.id)
    setChoice(null)
    setTyped('')
    setTab('review')
    seek(start, play)
  }

  function moveFlag(offset: number) {
    if (flags.length) focusFlag(flags[(currentFlag + offset + flags.length) % flags.length])
  }

  async function action(task: () => Promise<Recording>, message: string) {
    setBusy(true)
    try {
      const updated = await task()
      onChange(updated)
      setModal(null)
      setChoice(null)
      setTyped('')
      notify(message)
    } catch (error) {
      notify((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function correct(segment: Segment, newText: string, start = segment.start, end = segment.end, resolve = true) {
    return action(() => request<Recording>(`/recordings/${row.id}/segments/${segment.id}`, {
      method: 'PATCH', body: JSON.stringify({ version: segment.version, text: newText, start, end, resolve }),
    }), 'Transcript version saved')
  }

  function accept() {
    if (!active || !span || busy || !canEdit) return
    void correct(active, compose(span.before, answer, span.after))
  }

  function complete() {
    void action(() => request<Recording>(`/recordings/${row.id}/reviewed`, {
      method: 'POST', body: JSON.stringify({ revision: row.revision }),
    }), 'Recording marked reviewed')
  }

  async function exportAs(format: typeof exportFormats[number]) {
    setMenu(null)
    try { await download(`/recordings/${row.id}/export/${format}`); notify(`${format.toUpperCase()} exported`) }
    catch (error) { notify((error as Error).message) }
  }

  function openEditor(segment: Segment) {
    setEditTarget(segment)
    setModal('edit')
  }

  function openSpeakers(operation: string, label = speakers[0]?.[0]) {
    setSource(label ?? '')
    setSpeakerOperation(operation)
    setSplitSegment(row.segments.find(s => s.speaker === label)?.id ?? '')
    setModal('speakers')
  }

  function submitSpeaker(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void action(() => request<Recording>(`/recordings/${row.id}/speakers`, {
      method: 'PATCH', body: JSON.stringify({
        operation: speakerOperation, source, revision: row.revision,
        target: form.get('target') || undefined, name: String(form.get('name') || '').trim() || undefined,
        segment_id: splitSegment || undefined, word_index: Number(form.get('word_index')) || undefined,
      }),
    }), 'Speaker change saved')
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      const target = event.target as HTMLElement
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || modal ||
        ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(target.tagName) || target.isContentEditable) return
      if (event.code === 'Space') {
        event.preventDefault()
        playPause()
      }
      if (event.key === 'Enter') accept()
      if (event.key.toLowerCase() === 'j') seek(positionRef.current - 5)
      if (event.key.toLowerCase() === 'l') seek(positionRef.current + 5)
      if (active && canEdit && !busy && event.key.toLowerCase() === 'e') openEditor(active)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  useEffect(() => {
    if (!menu) return
    const close = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest('.export-wrap, .more-wrap')) setMenu(null)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(null) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape)
    }
  }, [menu])

  function openHistory() {
    setMenu(null)
    setEdits(null)
    setModal('history')
    request<Edit[]>(`/recordings/${row.id}/history`).then(setEdits).catch(error => {
      notify(error.message)
      setModal(null)
    })
  }

  const [flagLabel, flagTone] = active && span ? describeFlag(active, span) : ['', 'amber' as const]
  const top = span?.options[0]
  const total = active?.candidates.length ?? 0
  const picked = !!active && active.text === active.initial_text && active.flags.includes('disagreement') &&
    !active.flags.includes('unsure') && row.options.models.length > 1
  const explainer = !span || !top ? '' : span.options.length === 1
    ? `All ${counts[total] ?? total} models agree. Listen for who is speaking.`
    : top.models.length * 2 > total
      ? `${capital(counts[top.models.length] ?? String(top.models.length))} of ${counts[total] ?? total} models agree.${picked
        ? span.current === top.phrase ? ' SEA-LION picked the majority reading.' : ' SEA-LION picked another reading.' : ''}`
      : 'No majority, so you decide.'

  return <div className={`workbench ${inspectorOpen ? '' : 'inspector-collapsed'}`}>
    {toolbar && createPortal(<div className="more-wrap">
      <button className="icon-button" aria-label="More actions" aria-expanded={menu === 'more'}
        onClick={() => setMenu(menu === 'more' ? null : 'more')}><Ellipsis size={22} /></button>
      {menu === 'more' && <div className="menu">
        {exportFormats.map(format => <button key={format} onClick={() => void exportAs(format)}><Download size={15} /> Export {format.toUpperCase()}</button>)}
        <hr />
        <button onClick={openHistory}><History size={15} /> Version history</button>
        {canEdit && <button disabled={!canComplete} onClick={() => { setMenu(null); complete() }}><Check size={15} /> Mark reviewed</button>}
      </div>}
    </div>, toolbar)}
    <main className="review-main">
      <div className="review-heading marine-banner">
        <p className="kicker">Recording <span>·</span> Uploaded {formattedDate(row.created_at)}</p>
        <div className="title-line"><h1>{row.name}</h1>{flags.length ? <Pill tone="blue">{flags.length} {flags.length === 1 ? 'flag' : 'flags'} open</Pill> : row.status === 'reviewed' && <Pill tone="green">Reviewed</Pill>}</div>
        <div className="recording-actions">
          <p className="recording-meta mono">{fmtTime(row.duration)} · 16 kHz mono working copy
            {row.archive_format && ` · ${row.archive_format} archived`}
            {row.sha256 && <> · <span title={row.sha256}>sha256 {row.sha256.slice(0, 4)}…{row.sha256.slice(-4)}</span></>}
          </p>
          <div className="button-group">
            <div className="export-wrap">
              <button className="raised" aria-expanded={menu === 'export'} onClick={() => setMenu(menu === 'export' ? null : 'export')}><Download size={16} /> Export <ChevronDown size={14} /></button>
              {menu === 'export' && <div className="menu export-menu">{exportFormats.map(format =>
                <button key={format} onClick={() => void exportAs(format)}>{format.toUpperCase()}</button>)}</div>}
            </div>
            {canEdit && <button className="raised primary" disabled={!canComplete} onClick={complete}><Check size={16} /> Mark reviewed</button>}
          </div>
        </div>
      </div>
      <AudioPanel row={row} speakers={speakers} position={position} playing={playing} speed={speed}
        onSpeed={rate => { setSpeed(rate); player.current?.setPlaybackRate(rate) }} onToggle={playPause}
        onSeek={seek} onTime={updateTime} playerRef={player} report={notify} />
      <Panel label="Transcript" className="transcript-panel" tools={<>
        <Pill>Guideline v{row.guideline_version}</Pill>
        {flags.length > 0 && <span className="transcript-hint">Click a <mark>marked phrase</mark> to review it</span>}
        <button className="plain history-button" onClick={openHistory}><History size={16} /> History</button>
      </>}>
        <div className="transcript-lines">
          {segments.length === 0 && <p className="empty muted">{search ? 'No matching words or speakers.' : 'No transcript segments are available.'}</p>}
          {segments.map(segment => {
            const index = Math.max(0, speakers.findIndex(([label]) => label === segment.speaker))
            const open = segment.flags.length > 0 && !segment.resolved
            return <article key={segment.id} className={`transcript-row ${segment.id === active?.id ? 'active-row' : ''}`}>
              <SpeakerMark name={segment.speaker_name} index={index} />
              <div>
                <div className="segment-meta"><strong>{segment.speaker_name}</strong>
                  <button className="time-link mono" onClick={() => seek(segment.start, true)}>{fmtTime(segment.start, true)}</button>
                  {segment.flags.includes('overlap') && <Pill tone="amber">Overlap</Pill>}
                </div>
                <Utterance segment={segment} open={open} active={segment.id === active?.id}
                  onFlag={start => focusFlag(segment, start, true)} onSeek={start => seek(start, true)} />
              </div>
              {canEdit && <button className="icon-button segment-edit" aria-label={`Edit segment at ${fmtTime(segment.start, true)}`} onClick={() => openEditor(segment)}><Pencil size={15} /></button>}
            </article>
          })}
        </div>
        <div className="shortcuts mono">Space play · J / L seek 5 s{canEdit ? ' · Enter accept · E edit' : ''}</div>
      </Panel>
    </main>
    <aside id="review-inspector" className="inspector" aria-label="Review sidebar" hidden={!inspectorOpen}>
      <div className="inspector-tabs" role="tablist" aria-label="Recording details">
        <button role="tab" aria-selected={tab === 'review'} onClick={() => setTab('review')}>Review</button>
        <button role="tab" aria-selected={tab === 'pipeline'} onClick={() => setTab('pipeline')}>Pipeline</button>
      </div>
      <div className="inspector-body">
      {tab === 'pipeline' ? <Panel label="Local inference">
        <div className="padded pipeline-detail">
          <Pill tone={row.status === 'failed' ? 'red' : 'green'}>{row.stage}</Pill>
          <h3>ASR models</h3>
          <ul>{row.options.models.map(model => <li key={model}>{modelNames[model] ?? model}</li>)}</ul>
          <h3>Audio source SHA-256</h3><code>{row.sha256}</code>
          <h3>Timing</h3><p>16 kHz mono · {row.segments.length} transcript segments</p>
        </div>
      </Panel> : <>
        {active && span ? <section className="panel flag-card" aria-label={`Flag ${currentFlag + 1} of ${flags.length}`}>
          <h2 className="tag floating-tag">Flag {currentFlag + 1} of {flags.length}</h2>
          <div className="flag-timing">
            <div><Pill tone={flagTone}>{flagLabel}</Pill>
            <p className="mono muted">{fmtTime(active.start, true)} – {fmtTime(active.end, true)}</p></div>
            <button aria-label="Play flagged excerpt" className="raised excerpt-button" disabled={!audioUrl(row.id)} onClick={() => {
              player.current?.play(active.start, active.end).then(() => setPlaying(true)).catch(() => notify('Playback could not start'))
            }}><Play size={13} fill="currentColor" /></button>
          </div>
          <p className="flag-explainer">{explainer}</p>
          <p className="flag-quote mobile-only">“{span.before && `${span.before} `}<span className="gap">{typed.trim() || ' '}</span>{span.after && ` ${span.after}`}”</p>
          <div className="candidate-list">
            {span.options.map(({ phrase, models }) => {
              const isSelected = !typed.trim() && selected === phrase
              return <button key={phrase} disabled={!canEdit} className={`candidate ${isSelected ? 'selected' : ''}`}
                aria-pressed={isSelected} onClick={() => { setChoice(phrase); setTyped('') }}>
                <span className="candidate-title"><strong>{phrase || 'Omit this speech'}</strong>
                  {total > 0 && <small className="mono">{models.length} of {total}</small>}</span>
                <span className="mono">{models.length ? models.join(' · ') : 'Reviewer text'}{han.test(phrase) ? ' · Hanzi, per guideline' : ''}</span>
                {phrase === span.current && <span className="candidate-note">{picked ? 'SEA-LION picked this' : 'Current text'}</span>}
              </button>
            })}
          </div>
          {canEdit && <form onSubmit={event => { event.preventDefault(); accept() }}>
            <label className="field-label" htmlFor="correction">Or type the correct text</label>
            <input id="correction" className="flag-input" maxLength={16000} value={typed} placeholder="Type it yourself…"
              onChange={event => setTyped(event.target.value)} />
            <div className="flag-actions">
              <button className="raised primary" disabled={busy}>Accept</button>
              <button className="raised" type="button" disabled={flags.length < 2} onClick={() => moveFlag(1)}>Next</button>
            </div>
            <p className="flag-explainer">Accepting saves a new version. All model outputs stay on record.</p>
          </form>}
        </section> : <section className="panel clear-card"><Check size={20} /><div><strong>Flags cleared</strong><p className="muted">This recording has no open flags.</p></div></section>}
        {active && span && <section className="around mobile-only" aria-label="Around it">
          <h2 className="field-label">Around it</h2>
          {[previous, active].filter((segment): segment is Segment => !!segment).map(segment => {
            const index = Math.max(0, speakers.findIndex(([label]) => label === segment.speaker))
            return <article key={segment.id}>
              <SpeakerMark name={segment.speaker_name} index={index} />
              <button className="time-link mono" onClick={() => seek(segment.start, true)}>{fmtTime(segment.start, true)}</button>
              <p>{segment === active ? <>{span.before} <strong>{answer}</strong> {span.after}</> : segment.text}</p>
            </article>
          })}
        </section>}
        <section className="speakers-section">
          <h2 className="field-label">Speakers</h2>
          {speakers.map(([label, name], index) => <div className="speaker-row" key={label}>
            <span><SpeakerMark name={name} index={index} small />{name}</span>
            {canEdit && <button className="plain accent-text" onClick={() => openSpeakers('rename', label)}>Rename</button>}
          </div>)}
          {canEdit && speakers.length > 0 && <button className="plain secondary" onClick={() => openSpeakers(speakers.length > 1 ? 'merge' : 'split')}>Merge or split speakers</button>}
        </section>
        <section className="guideline-note">
          <h2 className="field-label label-row">Guideline v{row.guideline_version}<Info topic="the transcription guideline">
            The house rules every reviewer follows, so corrections stay consistent and can train the models.</Info></h2>
          <p>Particles: lah, leh, lor, meh, hor, sia, ah</p>
          <p>Mandarin and Hokkien words in Hanzi</p>
          <p>Keep fillers; drop false starts</p>
        </section>
      </>}
      </div>
    </aside>
    {inspectorOpen && active && span && canEdit && <div className="mobile-bar">
      <button className="raised" aria-label="Previous flag" disabled={flags.length < 2} onClick={() => moveFlag(-1)}><ChevronLeft size={22} /></button>
      <button className="raised primary" disabled={busy} onClick={accept}><span>Accept {answer || 'omission'}</span></button>
      <button className="raised" aria-label="Next flag" disabled={flags.length < 2} onClick={() => moveFlag(1)}><ChevronRight size={22} /></button>
    </div>}
    {modal === 'edit' && editTarget && <Modal title="Edit transcript segment" onClose={() => setModal(null)}>
      <form className="dialog-form" onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        void correct(editTarget, String(data.get('text')), Number(data.get('start')), Number(data.get('end')), data.get('resolve') === 'on')
      }}>
        <label>Transcript<textarea name="text" rows={4} defaultValue={editTarget.text} maxLength={16000} /></label>
        <div className="form-pair"><label>Start (seconds)<input type="number" name="start" step="any" min="0" max={row.duration} required defaultValue={editTarget.start} /></label>
        <label>End (seconds)<input type="number" name="end" step="any" min="0" max={row.duration} required defaultValue={editTarget.end} /></label></div>
        {editTarget.flags.length > 0 && !editTarget.resolved && <label className="check-line"><input type="checkbox" name="resolve" defaultChecked /> Resolve flag</label>}
        <button className="raised primary" disabled={busy}>Save version</button>
      </form>
    </Modal>}
    {modal === 'speakers' && <Modal title="Edit speakers" onClose={() => setModal(null)}>
      <form className="dialog-form" onSubmit={submitSpeaker}>
        <label>Action<select value={speakerOperation} onChange={event => setSpeakerOperation(event.target.value)}>
          <option value="rename">Rename speaker</option><option value="merge" disabled={speakers.length < 2}>Merge speakers</option><option value="split">Split speaker</option>
        </select></label>
        <label>Speaker<select value={source} onChange={event => {
          setSource(event.target.value)
          setSplitSegment(row.segments.find(s => s.speaker === event.target.value)?.id ?? '')
        }}>{speakers.map(([label, name]) => <option key={label} value={label}>{name}</option>)}</select></label>
        {speakerOperation === 'merge' ? <label>Merge into<select key={source} name="target" required>{speakers.filter(([label]) => label !== source).map(([label, name]) => <option key={label} value={label}>{name}</option>)}</select></label> : <label>New speaker name<input key={`${speakerOperation}-${source}`} name="name" maxLength={100} defaultValue={speakerOperation === 'rename' ? row.speakers[source] : ''} required={speakerOperation === 'rename'} /></label>}
        {speakerOperation === 'split' && <>
          <label>Segment<select value={splitSegment} onChange={event => setSplitSegment(event.target.value)} required>{row.segments.filter(s => s.speaker === source).map(s =>
            <option key={s.id} value={s.id}>{fmtTime(s.start, true)} · {s.text.slice(0, 40)}</option>)}</select></label>
          <label>Start of new speaker<select key={splitSegment} name="word_index"><option value="0">Beginning of segment</option>
            {row.segments.find(s => s.id === splitSegment)?.words.slice(1).map((word, index) =>
              <option key={index} value={index + 1}>{fmtTime(word.start, true)} · {word.text}</option>)}</select></label>
        </>}
        <button className="raised primary" disabled={busy}>Save speaker change</button>
      </form>
    </Modal>}
    {modal === 'history' && <Modal title="Version history" onClose={() => setModal(null)}>
      <div className="history-list">{edits === null ? <p>Loading versions…</p> : edits.length === 0 ? <p className="muted">No corrections yet.</p> : edits.map(edit =>
        <article key={edit.id}><div className="segment-meta"><strong>Version {edit.version} · {edit.action}</strong><span className="mono muted">{formattedDate(edit.created_at)}</span></div>
          <p className="muted">{edit.editor} · Guideline v{edit.guideline_version}</p>
          {edit.before.text !== edit.after.text && <><del>{edit.before.text}</del><p>{edit.after.text}</p></>}
          {edit.before.speaker_name !== edit.after.speaker_name && <p>{edit.before.speaker_name || 'New segment'} · {edit.after.speaker_name}</p>}
        </article>)}</div>
    </Modal>}
  </div>
}

export function ReviewEmpty({ onUpload }: { onUpload: () => void }) {
  return <div className="review-empty"><Search size={27} /><h1>No recordings ready for review</h1>
    <p>Recordings appear here after transcription finishes.</p><button className="raised" onClick={onUpload}>Open recordings</button></div>
}
