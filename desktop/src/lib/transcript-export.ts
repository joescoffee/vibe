import type { TextFormat } from '~/components/format-select'
import { formatTimestamp, speakerName, type Segment, type SpeakerNames } from '~/lib/transcript'
import { detectScript } from '~/lib/script-mix'
import { tidyTranscript } from '~/lib/transcript-tidy'

export type TranscriptExportContent = 'transcript' | 'summary' | 'both'

/**
 * Where a transcript came from, for an export that will be read outside Vibe.
 *
 * Every one of these already lives in the saved record, and until now no export format carried any
 * of them: the only "source" an export had was the display title. A transcript sitting in a
 * knowledge base with no date, language or origin cannot be filtered, attributed or re-fetched,
 * which is the first thing anything downstream needs of it.
 */
export interface TranscriptProvenance {
	/** The media the text came from. Rendered as a file name, never the path it sat in. */
	source?: string
	/** ISO 8601, as the record stores it. */
	createdAt?: string
	/** Whisper's language value, as the record stores it. */
	language?: string
	/** The model that produced the text. Rendered as a file name, for the same reason as `source`. */
	model?: string
	/** Overrides what the serializer measures from the text; normally left to it. */
	script?: 'traditional' | 'simplified' | 'mixed'
}

export interface TranscriptExportOptions {
	content: TranscriptExportContent
	showTimestamps: boolean
	showSpeakers: boolean
	speakerLabel: string
	/** Names the user gave the speakers; unnamed ones fall back to "<speakerLabel> N". */
	speakerNames?: SpeakerNames
	title: string
	direction: 'rtl' | 'ltr'
	theme?: 'dark' | 'light'
	/** Omitted when the caller has nothing; the block is then left out rather than emitted empty. */
	provenance?: TranscriptProvenance
	/** Run the deterministic cleaning over the prose formats. Off by default: see `proseSegments`. */
	tidy?: boolean
}

/** The last path component, for either separator. An export gets shared; a home directory should not travel with it. */
function fileName(value: string) {
	return value.split(/[/\\]/).pop()?.trim() || ''
}

/**
 * The provenance facts actually present, in a fixed order, as `[key, value]` pairs.
 *
 * Empty when nothing is known, so the caller leaves the block out entirely instead of emitting a
 * hollow one. A header that is always present but sometimes blank reads as "this transcript has no
 * source", which is a different claim from "nobody recorded one".
 */
/**
 * A local path keeps only its file name; a URL is kept whole.
 *
 * `fileName` on `https://example.com/watch?v=abc` returns `watch?v=abc` and throws the host away,
 * which is the one part of a link worth recording. The privacy reason for shortening a path -- an
 * export gets shared and a home directory should not travel with it -- does not apply to a public
 * address the user pasted in themselves.
 */
function sourceLabel(value: string) {
	const trimmed = value.trim()
	return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : fileName(trimmed)
}

export function provenanceEntries(provenance: TranscriptProvenance | undefined, segments: Segment[] = []): [string, string][] {
	// Measured here rather than asked of the caller. Whisper has one `zh` language and no script
	// control, so a long recording can start Traditional and drift to Simplified; the text is right
	// here and every caller would otherwise have to remember to look. `undefined` for anything
	// without Chinese in it, so a non-Chinese transcript gains no field it cannot have an opinion on.
	const script = provenance?.script ?? detectScript(segments.map((segment) => segment.text).join(''))
	if (!provenance && !script) return []
	const pairs: [string, string | undefined][] = [
		['source', provenance?.source && sourceLabel(provenance.source)],
		['transcribed', provenance?.createdAt?.trim()],
		['language', provenance?.language?.trim()],
		['script', script],
		['model', provenance?.model && fileName(provenance.model)],
	]
	return pairs.filter((pair): pair is [string, string] => Boolean(pair[1]))
}

/**
 * YAML front matter for the markdown export, or `''` when there is nothing to say.
 *
 * Values go through `JSON.stringify`. YAML's plain scalars choke on a leading `&` or `*` and on
 * `: ` anywhere, and both the title and a file name are user text; JSON string syntax is valid
 * YAML, so quoting everything is correct and is one rule instead of several.
 */
function frontMatter(options: TranscriptExportOptions, segments: Segment[]) {
	const entries = provenanceEntries(options.provenance, segments)
	if (!entries.length) return ''
	const title = options.title.trim()
	const lines: [string, string][] = title ? [['title', title], ...entries] : entries
	return ['---', ...lines.map(([key, value]) => `${key}: ${JSON.stringify(value)}`), '---'].join('\n')
}

/** How a prose export groups consecutive segments from one speaker. */
export interface SpeakerTurnLimits {
	/** Characters after which a turn is split, so one speaker's monologue stays paragraph-shaped. */
	maxChars: number
	/** Centiseconds of silence that start a new paragraph even within one speaker's turn. */
	maxGap: number
}

/**
 * 1500 characters is a paragraph both a reader and a retriever can use. 200 centiseconds is the
 * shortest silence that reliably marks a thought a speaker finished rather than a pause mid-clause.
 */
export const DEFAULT_SPEAKER_TURN_LIMITS: SpeakerTurnLimits = { maxChars: 1500, maxGap: 200 }

/**
 * Group consecutive segments from one speaker into paragraphs.
 *
 * Whisper emits a segment every few seconds and every prose export wrote one paragraph per segment.
 * A 784-line export of a single-speaker talk came out as 196 fragments, each with its own bolded
 * header and none of them a whole thought: anything downstream chunking that file by structure had
 * no structure to find, and chunking it by size cut mid-sentence.
 *
 * Three boundaries end a paragraph -- a different speaker, a silence longer than `maxGap`, and
 * `maxChars`, which stops a monologue becoming one block too big to retrieve. The machine formats
 * (`srt`, `vtt`, `json`, `csv`) keep per-segment granularity, which is what they exist for.
 */
export function mergeSpeakerTurns(segments: Segment[], limits: SpeakerTurnLimits = DEFAULT_SPEAKER_TURN_LIMITS): Segment[] {
	const merged: Segment[] = []
	for (const segment of segments) {
		const text = segment.text.trim()
		const open = merged[merged.length - 1]
		const continues =
			open !== undefined &&
			open.speaker === segment.speaker &&
			segment.start - open.stop <= limits.maxGap &&
			open.text.length + 1 + text.length <= limits.maxChars
		if (continues) {
			open.stop = segment.stop
			open.text = open.text ? `${open.text} ${text}` : text
			continue
		}
		merged.push({ ...segment, text })
	}
	return merged
}

/**
 * The paragraphs a prose export renders: grouped by speaker turn, and cleaned when asked.
 *
 * `tidy` defaults to off, and that default is deliberate rather than cautious. Cleaning changes
 * what the exported text says, and the saved record stays as whisper produced it either way -- so
 * turning it on has to be the user's choice, made where they can see the preview change.
 *
 * A paragraph that cleans down to nothing -- a turn that was only `[laughter]` -- is dropped
 * rather than rendered as an empty block with a timestamp header above it.
 */
export function proseSegments(segments: Segment[], tidy = false): Segment[] {
	const merged = mergeSpeakerTurns(segments)
	if (!tidy) return merged
	return merged.map((segment) => ({ ...segment, text: tidyTranscript(segment.text) })).filter((segment) => segment.text)
}

export function includesTranscript(content: TranscriptExportContent) {
	return content !== 'summary'
}

export function includesSummary(content: TranscriptExportContent) {
	return content !== 'transcript'
}

function timestamp(start: number, stop: number, decimalMarker = '.', alwaysIncludeHours = false) {
	return `${formatTimestamp(start, alwaysIncludeHours, decimalMarker)} --> ${formatTimestamp(stop, alwaysIncludeHours, decimalMarker)}`
}

function speaker(segment: Segment, options: TranscriptExportOptions) {
	return options.showSpeakers && segment.speaker != null ? speakerName(segment.speaker, options.speakerLabel, options.speakerNames) : ''
}

/** The name a user chose for a speaker, when they chose one — machine formats carry it beside the index. */
function chosenSpeakerName(segment: Segment, options: TranscriptExportOptions) {
	const name = segment.speaker != null ? options.speakerNames?.[segment.speaker]?.trim() : undefined
	return name || undefined
}

export function segmentMetadata(segment: Segment, options: TranscriptExportOptions) {
	const time = options.showTimestamps ? timestamp(segment.start, segment.stop) : ''
	const directionalTime = time && options.direction === 'rtl' ? `\u2066${time}\u2069` : time
	return [directionalTime, speaker(segment, options)].filter(Boolean).join(' · ')
}

function sectioned(transcript: string, summary: string, options: TranscriptExportOptions, heading: (value: string) => string) {
	if (options.content === 'transcript') return transcript
	if (options.content === 'summary') return summary
	return `${heading('Transcript')}\n\n${transcript}\n\n${heading('Summary')}\n\n${summary}`
}

function serializeText(segments: Segment[], summary: string, options: TranscriptExportOptions) {
	const transcript = proseSegments(segments, options.tidy)
		.map((segment) => {
			const metadata = segmentMetadata(segment, options)
			return `${metadata ? `${metadata}\n` : ''}${segment.text.trim()}`
		})
		.join('\n\n')
	return sectioned(transcript, summary, options, (heading) => heading)
}

function serializeMarkdown(segments: Segment[], summary: string, options: TranscriptExportOptions) {
	const transcript = proseSegments(segments, options.tidy)
		.map((segment) => {
			const metadata = segmentMetadata(segment, options)
			return `${metadata ? `**${metadata}**\n\n` : ''}${segment.text.trim()}`
		})
		.join('\n\n')
	const content = sectioned(transcript, summary, options, (heading) => `## ${heading}`)
	const body = options.title.trim() ? `# ${options.title.trim()}\n\n${content}` : content
	const head = frontMatter(options, segments)
	return head ? `${head}\n\n${body}` : body
}

function subtitleText(segment: Segment, options: TranscriptExportOptions) {
	const prefix = speaker(segment, options)
	return `${prefix ? `[${prefix}] ` : ''}${segment.text.trim().replace(/-->/g, '->')}`
}

function serializeSrt(segments: Segment[], summary: string, options: TranscriptExportOptions) {
	const cues = includesTranscript(options.content)
		? segments.map((segment, index) => `${index + 1}\n${timestamp(segment.start, segment.stop, ',', true)}\n${subtitleText(segment, options)}`).join('\n\n')
		: ''
	const summaryBlock = includesSummary(options.content) ? `NOTE Summary\n${summary}` : ''
	return [cues, summaryBlock].filter(Boolean).join('\n\n')
}

function serializeVtt(segments: Segment[], summary: string, options: TranscriptExportOptions) {
	const cues = includesTranscript(options.content)
		? segments.map((segment) => `${timestamp(segment.start, segment.stop)}\n${subtitleText(segment, options)}`).join('\n\n')
		: ''
	const summaryBlock = includesSummary(options.content) ? `NOTE Summary\n${summary}` : ''
	return `WEBVTT\n\n${[cues, summaryBlock].filter(Boolean).join('\n\n')}`
}

function escapeHtml(value: string) {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function htmlText(value: string) {
	return escapeHtml(value).replace(/\r?\n/g, '<br>')
}

function serializeHtml(segments: Segment[], summary: string, options: TranscriptExportOptions) {
	const dark = options.theme === 'dark'
	const palette = dark
		? { background: '#181818', foreground: '#ececec', muted: '#a3a3a3', primary: '#60a5fa', border: '#303030' }
		: { background: '#ffffff', foreground: '#1a1c1f', muted: '#6e6e6e', primary: '#2563eb', border: '#e6e6e6' }
	const transcript = proseSegments(segments, options.tidy)
		.map((segment) => {
			const metadata = segmentMetadata(segment, options)
			return `<article class="segment">${metadata ? `<div class="metadata">${escapeHtml(metadata)}</div>` : ''}<p>${htmlText(segment.text.trim())}</p></article>`
		})
		.join('\n')
	const sections: string[] = []
	if (includesTranscript(options.content)) {
		sections.push(`<section class="transcript">${options.content === 'both' ? '<h2>Transcript</h2>' : ''}${transcript}</section>`)
	}
	if (includesSummary(options.content)) {
		sections.push(`<section class="summary">${options.content === 'both' ? '<h2>Summary</h2>' : ''}<p>${htmlText(summary)}</p></section>`)
	}
	const title = options.title.trim()
	return [
		'<!doctype html>',
		`<html dir="${options.direction}">`,
		'<head>',
		'<meta charset="utf-8">',
		`<meta name="color-scheme" content="${dark ? 'dark' : 'light'}">`,
		`<title>${escapeHtml(title)}</title>`,
		`<style>:root{color-scheme:${dark ? 'dark' : 'light'}}html,body{min-height:100%;margin:0;background:${palette.background};color:${palette.foreground}}.html{box-sizing:border-box;min-height:100vh;font-family:Roboto,Arial,sans-serif;max-width:1000px;margin:auto;padding:22px;line-height:1.5;background:${palette.background};color:${palette.foreground}}.html h1{text-align:center;color:${palette.primary}}.html h2{border-bottom:1px solid ${palette.border};padding-bottom:.35rem}.html .segment{margin-top:18px}.html .metadata{font-size:.8rem;font-weight:600;color:${palette.muted}}.html .segment p,.html .summary p{white-space:normal}</style>`,
		'</head>',
		'<body>',
		`<main class="html printable" dir="${options.direction}">`,
		title ? `<h1>${escapeHtml(title)}</h1>` : '',
		...sections,
		'</main>',
		'</body>',
		'</html>',
	]
		.filter(Boolean)
		.join('\n')
}

function serializeJson(segments: Segment[], summary: string, options: TranscriptExportOptions) {
	const output: { title?: string; source?: Record<string, string>; direction: 'rtl' | 'ltr'; transcript?: object[]; summary?: string } = {
		direction: options.direction,
	}
	if (options.title.trim()) output.title = options.title.trim()
	const provenance = provenanceEntries(options.provenance, segments)
	if (provenance.length) output.source = Object.fromEntries(provenance)
	if (includesTranscript(options.content)) {
		output.transcript = segments.map((segment) => {
			const row: { start?: number; stop?: number; speaker?: number; speakerName?: string; text: string } = { text: segment.text.trim() }
			if (options.showTimestamps) {
				row.start = segment.start / 100
				row.stop = segment.stop / 100
			}
			if (options.showSpeakers && segment.speaker != null) {
				row.speaker = segment.speaker + 1
				const name = chosenSpeakerName(segment, options)
				if (name) row.speakerName = name
			}
			return row
		})
	}
	if (includesSummary(options.content)) output.summary = summary
	return JSON.stringify(output, null, 2)
}

/**
 * Quoting stops a comma breaking the column. It does not stop a spreadsheet *evaluating* the cell:
 * Excel, Numbers and LibreOffice all read a leading `=`, `+`, `-`, `@`, tab or CR as the start of
 * a formula even inside quotes. Transcript text is untrusted by construction -- it is whatever was
 * said, or whatever a model hallucinated from it -- so a line beginning `=cmd|...` becomes a
 * formula in the reader's spreadsheet. A leading apostrophe is the conventional neutraliser and
 * every major spreadsheet strips it on display.
 */
function escapeCsv(value: string | number) {
	const text = String(value)
	const neutralised = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
	return `"${neutralised.replace(/"/g, '""')}"`
}

function serializeCsv(segments: Segment[], summary: string, options: TranscriptExportOptions) {
	const header = ['content', ...(options.showTimestamps ? ['start', 'end'] : []), ...(options.showSpeakers ? ['speaker'] : []), 'text']
	const rows: Array<Array<string | number>> = []
	if (includesTranscript(options.content)) {
		for (const segment of segments) {
			rows.push([
				'transcript',
				...(options.showTimestamps ? [formatTimestamp(segment.start, true, '.'), formatTimestamp(segment.stop, true, '.')] : []),
				...(options.showSpeakers ? [segment.speaker != null ? (chosenSpeakerName(segment, options) ?? segment.speaker + 1) : ''] : []),
				segment.text.trim(),
			])
		}
	}
	if (includesSummary(options.content)) {
		rows.push(['summary', ...(options.showTimestamps ? ['', ''] : []), ...(options.showSpeakers ? [''] : []), summary])
	}
	return [header.join(','), ...rows.map((row) => row.map(escapeCsv).join(','))].join('\n')
}

function serializeDocumentPreview(segments: Segment[], summary: string, options: TranscriptExportOptions) {
	const content = serializeText(segments, summary, options)
	return [options.title.trim(), content].filter(Boolean).join('\n\n')
}

export function serializeTranscriptExport(format: TextFormat, segments: Segment[], summary: string | undefined, options: TranscriptExportOptions): string {
	const normalizedSummary = summary?.trim() ?? ''
	switch (format) {
		case 'md':
			return serializeMarkdown(segments, normalizedSummary, options)
		case 'srt':
			return serializeSrt(segments, normalizedSummary, options)
		case 'vtt':
			return serializeVtt(segments, normalizedSummary, options)
		case 'html':
			return serializeHtml(segments, normalizedSummary, options)
		case 'json':
			return serializeJson(segments, normalizedSummary, options)
		case 'csv':
			return serializeCsv(segments, normalizedSummary, options)
		case 'docx':
		case 'pdf':
			return serializeDocumentPreview(segments, normalizedSummary, options)
		case 'normal':
			return serializeText(segments, normalizedSummary, options)
	}
}
