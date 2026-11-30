import type { AuditEvent, Edit, Recording, RecordingSummary, Segment, Status, Turn, Word } from './types'
import demoPeaks from './demoPeaks.json' with { type: 'json' }

const key = 'beebop-demo-v3'
const samplePeaks: Record<string, number[]> = demoPeaks
const modelIds = [
  'MERaLiON/MERaLiON-3-3B-ASR',
  'knoveleng/polyglot-lion-1.7b',
  'openai/whisper-large-v3',
]
type DemoState = { recordings: Recording[]; edits: Edit[]; audit: AuditEvent[] }
/** An alternate is Whisper's reading of the phrase, or Polyglot-Lion's and Whisper's readings as a pair. */
type Line = [start: number, end: number, speaker: string, text: string, phrase?: string, alternate?: string | [string, string], overlap?: boolean]
type Correction = Pick<Segment, 'version' | 'text' | 'start' | 'end'> & { resolve?: boolean }
type SpeakerChange = { revision: number; operation: 'merge' | 'rename' | 'split'; source: string; target?: string; name?: string; segment_id?: string; word_index?: number }

function timedWords(text: string, start: number, end: number, phrase = '', overlap = false): Word[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  const span = (end - start) / tokens.length
  const marked = phrase ? text.slice(0, text.indexOf(phrase)).trim().split(/\s+/).filter(Boolean).length : -1
  const markedSize = phrase ? phrase.split(/\s+/).length : 0
  return tokens.map((token, index) => {
    const flagged = index >= marked && index < marked + markedSize
    return { text: token, start: start + index * span, end: start + (index + 1) * span,
      flagged, overlap: overlap && (markedSize === 0 || flagged), agreement: flagged ? 2 / 3 : 1 }
  })
}

function sampleSegment(recordId: string, line: Line, index: number): Segment {
  const [start, end, speaker, text, phrase, alternate, overlap] = line
  return {
    id: `${recordId}-${index + 1}`, start, end, speaker, speaker_name: `Speaker ${speaker}`,
    initial_text: text, text, words: timedWords(text, start, end, phrase, overlap),
    flags: phrase ? [overlap ? 'overlap' : 'disagreement'] : [],
    candidates: modelIds.map((model_id, candidate) => {
      const reading = Array.isArray(alternate) ? candidate ? alternate[candidate - 1] : undefined : candidate === 2 ? alternate : undefined
      return { model_id, model_commit: 'sample', text: phrase && reading ? text.replace(phrase, reading) : text }
    }),
    resolved: false, version: 0,
  }
}

const vendorLines: Line[] = [
  [98.2, 103.8, 'A', 'So the vendor meeting shift to Thursday already lah, can or not?'],
  [104.9, 108.9, 'B', 'Thursday can, but morning I got the audit walk-through leh.', 'audit walk-through', 'order walk through'],
  [109.6, 112.3, 'A', 'Then after lunch lor. Two-thirty, the usual room.'],
  [113, 117.4, 'B', 'Okay. You send me the 那个 deck first, I take a look tonight.', '那个 deck', ['nah-ge deck', 'naga deck']],
  [118.4, 122.1, 'A', 'Wah, tonight ah? Still not done, need the numbers from finance.', 'Wah, tonight ah?', undefined, true],
  [119.1, 122.6, 'B', 'Aiyah, just put placeholder first, later we update.', undefined, undefined, true],
  [128.2, 133.1, 'A', 'Okay, I’ll put the draft in the shared folder before lunch.'],
  [134.4, 138.9, 'B', 'Thanks. I’ll tell the vendor that we changed the time.'],
]

function recording(id: string, name: string, duration: number, created: string, status: Status,
  speakerCount: number, lines: Line[] = []): Recording {
  const speakers = Object.fromEntries(Array.from({ length: speakerCount }, (_, index) => {
    const label = String.fromCharCode(65 + index)
    return [label, `Speaker ${label}`]
  }))
  const segments = lines.map((line, index) => sampleSegment(id, line, index))
  const extent = lines.map<Turn>(([start, end, speaker]) => ({ start, end, speaker }))
  const peaks = samplePeaks[id] ?? []
  return { id, name, duration, created_at: `2026-11-${created}:00+08:00`, filename: `${name}.wav`,
    status, speakers, speaker_count: speakerCount, guideline_version: '1.2',
    sha256: id === 'vendor-meeting' ? '9f3c7d9df2b3a257d4b03248c6f27b1f8aeb24dd1607e2a1bef48ef349cae21a' : '',
    stage: status === 'processing' ? 'Transcribe · model 2 of 3' : status === 'reviewed' ? 'Reviewed' :
      status === 'no_speech' ? 'No speech found' : 'Ready for review',
    progress: status === 'processing' ? 46 : 100, revision: 0, archive_format: 'FLAC', audio_ready: peaks.length > 0,
    flag_count: segments.filter(segment => segment.flags.length).length,
    peaks, diarization: { regular: extent, exclusive: extent },
    segments, options: { models: ['meralion', 'polyglot', 'whisper'] },
  }
}

function seed(): DemoState {
  const recordings = [
    recording('vendor-meeting', 'Vendor meeting reschedule', 378, '27T10:41', 'needs_review', 2, vendorLines),
    recording('radio-check', 'Depot radio check', 584, '27T10:52', 'processing', 3),
    recording('depot-handover', 'Depot handover, night shift', 842, '26T08:15', 'needs_review', 3, [
      [4.2, 8, 'A', 'The night shift is taking over at west gate.', 'west gate', 'Westgate'],
      [9.3, 13, 'B', 'One vehicle is still in bay seven.', 'bay seven', 'day seven'],
      [15.1, 18.2, 'C', 'The relief team can wait at the guardhouse.', 'guardhouse', 'gatehouse'],
      [30.8, 35, 'A', 'Make sure the third radio is charging.', 'third radio', 'spare radio'],
      [45.7, 48, 'C', 'The west lane has a temporary light.', 'temporary light', 'temporary line'],
      [58.1, 63, 'B', 'Check the access log after midnight.', 'access log', 'access lock'],
      [189, 194, 'A', 'The maintenance crew needs the keys for sector three.', 'sector three', 'section three'],
      [207, 211, 'C', 'The canteen closes at eleven tonight.', 'eleven', 'seven'],
      [355, 358.2, 'B', 'I’ll ask the control room.', 'control room', 'control booth'],
    ]),
    recording('ops-call', 'Ops call 0412', 227, '26T16:30', 'needs_review', 2, [
      [4.3, 9, 'A', 'Can send another team over to loading bay three?', 'bay three', 'bay two'],
      [10.1, 11.9, 'B', 'Can. Give us five minutes.'],
    ]),
    recording('site-walk', 'Site walk, phone memo', 41, '25T14:02', 'no_speech', 0),
    recording('team-stand-up', 'Team stand-up, 24 Nov', 690, '24T09:05', 'reviewed', 4, [
      [13.8, 18, 'A', 'Let’s check the open items before we share the update.'],
      [19, 22.4, 'B', 'The new schedule is ready for review.'],
      [22.9, 25.6, 'C', 'I’ll add the timeline to the notes.'],
      [26, 29, 'D', 'I’ll check again with the team this afternoon.'],
    ]),
    recording('safety-briefing', 'Safety briefing', 485, '22T11:20', 'reviewed', 1, [
      [5, 9.8, 'A', 'Please sign in before entering the workshop.'],
      [10.4, 15.4, 'A', 'Collect eye protection from the station by the entrance.'],
    ]),
  ]
  const [standUp, safety] = [recordings[5], recordings[6]]
  // Sample corrections on lines that have sample audio, so each clip plays in Training data.
  const corrected = (recording: Recording, index: number, change: Partial<Segment>, editor: string, created: string): Edit => {
    const segment = recording.segments[index]
    segment.version += 1
    const speaker = change.speaker !== undefined
    return {
      id: `sample-edit-${segment.id}`, recording_id: recording.id, recording_name: recording.name, segment_id: segment.id,
      version: segment.version, action: speaker ? 'merge' : 'correction', editor, guideline_version: '1.2',
      created_at: `2026-11-${created}:00+08:00`, before: { ...structuredClone(segment), version: segment.version - 1, ...change }, after: structuredClone(segment),
    }
  }
  return {
    recordings,
    edits: [
      corrected(standUp, 3, { speaker: 'E', speaker_name: 'Speaker E' }, 'Shawn Tan', '24T10:18'),
      corrected(standUp, 2, { text: 'I’ll add the time line to the notes.' }, 'Shawn Tan', '24T10:12'),
      corrected(standUp, 1, { text: 'The new schedule is ready for preview.' }, 'Shawn Tan', '24T10:07'),
      corrected(safety, 1, { text: 'Collect eye protection from the station by the entrants.' }, 'Jun Lim', '22T12:06'),
      corrected(safety, 0, { text: 'Please sign before entering the workshop.' }, 'Jun Lim', '22T12:02'),
    ],
    audit: [
      { id: 'sample-view', actor: 'shawn.tan', action: 'view', object_id: 'vendor-meeting',
        detail: { name: 'Vendor meeting reschedule' }, timestamp: '2026-11-27T11:00:00+08:00' },
      { id: 'sample-upload', actor: 'shawn.tan', action: 'upload', object_id: 'vendor-meeting',
        detail: { name: 'Vendor meeting reschedule' }, timestamp: '2026-11-27T10:41:00+08:00' },
      { id: 'sample-login', actor: 'shawn.tan', action: 'login', object_id: 'session',
        detail: { acr: '2' }, timestamp: '2026-11-27T10:40:00+08:00' },
    ],
  }
}

function load(): DemoState {
  try {
    const stored = localStorage.getItem(key)
    if (stored) return JSON.parse(stored) as DemoState
  } catch {
    // A fresh demo remains available when browser storage is blocked or stale.
  }
  return seed()
}

let state: DemoState

function persist() {
  try { localStorage.setItem(key, JSON.stringify(state)) } catch { /* Keep changes for this tab. */ }
}

function event(action: string, object_id: string, detail: Record<string, unknown> = {}) {
  state.audit.unshift({ id: crypto.randomUUID(), actor: 'shawn.tan', action, object_id, detail, timestamp: new Date().toISOString() })
  state.audit = state.audit.slice(0, 500)
  persist()
}

function record(id: string): Recording {
  const found = state.recordings.find(item => item.id === id)
  if (!found) throw new Error('Recording was not found')
  return found
}

function version(recording: Recording, segment: Segment, action: string, before: Partial<Segment>) {
  segment.version += 1
  state.edits.unshift({
    id: crypto.randomUUID(), recording_id: recording.id, recording_name: recording.name,
    segment_id: segment.id, version: segment.version, action, editor: 'Shawn Tan',
    guideline_version: recording.guideline_version, created_at: new Date().toISOString(),
    before, after: structuredClone(segment),
  })
}

function changed(recording: Recording) {
  recording.revision += 1
  recording.status = 'needs_review'
  recording.stage = 'Ready for review'
  recording.speaker_count = Object.keys(recording.speakers).length
  recording.flag_count = recording.segments.filter(segment => segment.flags.length && !segment.resolved).length
  recording.segments.sort((left, right) => left.start - right.start)
}

function isReviewable(recording: Recording, revision?: number) {
  if (recording.status !== 'needs_review' && recording.status !== 'reviewed') throw new Error('The transcript is not ready for review')
  if (revision !== undefined && recording.revision !== revision) throw new Error('The transcript changed. Reopen it to load the latest version.')
}

function correct(recording: Recording, id: string, body: Correction) {
  isReviewable(recording)
  const segment = recording.segments.find(item => item.id === id)
  if (!segment) throw new Error('Segment was not found')
  if (segment.version !== body.version) throw new Error('The segment changed. Reopen it to load the latest version.')
  if (!Number.isFinite(body.start + body.end) || body.start < 0 || body.start >= body.end || body.end > recording.duration) {
    throw new Error('Segment boundaries must be ordered and within the recording')
  }
  const before = structuredClone(segment)
  const text = body.text.trim().replace(/\s+/g, ' ')
  if (text !== segment.text || body.start !== segment.start || body.end !== segment.end) {
    segment.words = timedWords(text, body.start, body.end).map(word => ({ ...word, agreement: null, estimated: true }))
  }
  Object.assign(segment, { text, start: body.start, end: body.end, resolved: body.resolve !== false || segment.resolved })
  version(recording, segment, 'correction', before)
  changed(recording)
  event('edit', recording.id, { segment: id, version: segment.version })
}

function editSpeakers(recording: Recording, body: SpeakerChange) {
  isReviewable(recording, body.revision)
  const { operation, source, target, name, segment_id, word_index } = body
  const speakers = recording.speakers
  if (!Object.hasOwn(speakers, source)) throw new Error('Speaker is no longer present')
  let affected = recording.segments.filter(segment => segment.speaker === source)
  const before = new Map(affected.map(segment => [segment.id, structuredClone(segment)]))
  if (operation === 'rename') {
    if (!name?.trim()) throw new Error('Enter a speaker name')
    speakers[source] = name.trim()
  } else if (operation === 'merge') {
    if (!target || target === source || !Object.hasOwn(speakers, target)) throw new Error('Select another speaker to merge into')
    affected.forEach(segment => { segment.speaker = target })
    delete speakers[source]
  } else {
    const segment = affected.find(item => item.id === segment_id)
    if (!segment) throw new Error('Select a segment from the source speaker')
    const point = word_index == null ? undefined : segment.words[word_index]?.start
    if (word_index != null && (point === undefined || point <= segment.start || point >= segment.end)) {
      throw new Error('Select a word with a distinct timestamp inside the segment')
    }
    let index = 1
    while (Object.hasOwn(speakers, `reviewer-speaker-${index}`)) index += 1
    const label = `reviewer-speaker-${index}`
    speakers[label] = name?.trim() || `Speaker ${Object.keys(speakers).length + 1}`
    affected = [segment]
    if (word_index != null && point !== undefined) {
      const words = segment.words.slice(word_index)
      const right = { ...segment, id: crypto.randomUUID(), speaker: label, version: 0, words, start: point, text: words.map(word => word.text).join(' ') }
      segment.words = segment.words.slice(0, word_index).map(word => ({ ...word, end: Math.min(word.end, point) }))
      segment.end = point
      segment.text = segment.words.map(word => word.text).join(' ')
      recording.segments.push(right)
      affected.push(right)
    } else {
      segment.speaker = label
    }
    if (!recording.segments.some(item => item.speaker === source)) delete speakers[source]
  }
  for (const segment of affected) {
    segment.speaker_name = speakers[segment.speaker]
    version(recording, segment, operation, before.get(segment.id) ?? {})
  }
  changed(recording)
  event('edit', recording.id, { operation, source, target })
}

function summary(recording: Recording): RecordingSummary {
  const { speakers, guideline_version, peaks, diarization, segments, options, ...value } = recording
  return value
}

export async function demoRequest<T>(path: string, options?: RequestInit): Promise<T> {
  state ??= load()
  const url = new URL(path, 'http://beebop.local')
  const [route, id, action, segmentId] = url.pathname.split('/').slice(1).map(decodeURIComponent)
  const method = options?.method ?? 'GET'
  const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined
  let result: unknown
  if (route === 'recordings' && !id) {
    if (method === 'POST') throw new Error('Uploads require the Beebop workstation. Open a sample recording to try review.')
    const query = (url.searchParams.get('q') ?? '').trim().toLowerCase()
    result = state.recordings.filter(item =>
      [item.name, ...Object.values(item.speakers), ...item.segments.map(segment => segment.text)]
        .some(value => value.toLowerCase().includes(query)),
    ).map(summary)
  } else if (route === 'recordings') {
    const item = record(id)
    if (method === 'PATCH' && action === 'segments') correct(item, segmentId, body)
    else if (method === 'PATCH' && action === 'speakers') editSpeakers(item, body)
    else if (method === 'POST' && action === 'reviewed') {
      isReviewable(item, body.revision)
      if (item.flag_count) throw new Error('Resolve the open flags before marking this recording reviewed')
      item.status = 'reviewed'
      item.stage = 'Reviewed'
      item.revision += 1
      event('review', item.id, { revision: item.revision })
    } else if (action === 'history') {
      result = state.edits.filter(edit => edit.recording_id === id)
      event('view_history', id)
    } else if (!action && method === 'GET') {
      event('view', id, { name: item.name })
    } else {
      throw new Error('This action requires the Beebop workstation')
    }
    result ??= item
  } else if (route === 'training') {
    event('view', 'training')
    result = state.edits
  } else if (route === 'audit') {
    result = state.audit
  } else if (route === 'session') {
    result = { name: 'Shawn Tan', roles: ['admin'], guideline_version: '1.2' }
  } else if (route === 'evaluation') {
    result = null
  } else {
    throw new Error('Demo endpoint was not found')
  }
  return structuredClone(result) as T
}

export function demoAudio(recordId: string): string | undefined {
  return Object.hasOwn(samplePeaks, recordId) ? `${import.meta.env.BASE_URL}samples/${recordId}.mp3` : undefined
}

function timeCode(seconds: number, milliseconds = false) {
  const value = Math.round(seconds * 1000)
  const clock = [Math.floor(value / 3600000), Math.floor(value / 60000) % 60, Math.floor(value / 1000) % 60]
    .map(number => String(number).padStart(2, '0')).join(':')
  return milliseconds ? `${clock},${String(value % 1000).padStart(3, '0')}` : clock
}

function exportLines(recording: Recording): string[] {
  return recording.segments.filter(segment => segment.text)
    .map(segment => `[${timeCode(segment.start)}] ${segment.speaker_name}: ${segment.text}`)
}

function manifest(url: URL): string {
  const versions = new Map(state.edits.map(edit => [`${edit.segment_id}:${edit.version}`, edit]))
  const rows = state.recordings.flatMap(recording => recording.segments.flatMap(segment => {
    const edit = versions.get(`${segment.id}:${segment.version}`)
    if (!edit || !segment.text || (segment.flags.length > 0 && !segment.resolved)) return []
    if (url.searchParams.get('guideline') !== 'false' && edit.guideline_version !== recording.guideline_version) return []
    if (url.searchParams.get('exclude_overlap') !== 'false' && (segment.flags.includes('overlap') || segment.words.some(word => word.overlap))) return []
    return [{ audio_path: `sample://${recording.id}/working.wav`, start: segment.start, end: segment.end,
      text: segment.text, speaker: segment.speaker_name, guideline_version: edit.guideline_version,
      ...(url.searchParams.get('candidates') === 'true' ? { candidates: segment.candidates } : {}) }]
  }))
  event('export', 'training', { format: 'jsonl', segments: rows.length })
  return rows.map(row => JSON.stringify(row) + '\n').join('')
}

export async function demoDownload(path: string) {
  state ??= load()
  const url = new URL(path, 'http://beebop.local')
  const [route, id, action, format] = url.pathname.split('/').slice(1).map(decodeURIComponent)
  let filename = 'beebop-training.jsonl'
  let blob: Blob
  if (route === 'training' && id === 'manifest') {
    blob = new Blob([manifest(url)], { type: 'application/x-ndjson' })
  } else if (route === 'recordings' && action === 'export') {
    const recording = record(id)
    isReviewable(recording)
    filename = `${recording.name}.${format}`
    if (format === 'json') {
      blob = new Blob([JSON.stringify(recording, null, 2)], { type: 'application/json' })
    } else if (format === 'srt') {
      const cues = recording.segments.filter(segment => segment.text).map((segment, index) =>
        `${index + 1}\n${timeCode(segment.start, true)} --> ${timeCode(segment.end, true)}\n${segment.speaker_name}: ${segment.text}`,
      )
      blob = new Blob([cues.join('\n\n') + '\n'], { type: 'application/x-subrip' })
    } else if (format === 'docx') {
      const { docx } = await import('./demoDocx')
      blob = docx(recording.name, exportLines(recording))
    } else if (format === 'txt') {
      blob = new Blob([exportLines(recording).join('\n') + '\n'], { type: 'text/plain;charset=utf-8' })
    } else {
      throw new Error('Unknown export format')
    }
    event('export', id, { format, revision: recording.revision })
  } else {
    throw new Error('Demo export was not found')
  }
  const downloadUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = downloadUrl
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
}
