import { describe, expect, it } from 'vitest'
import { mergeSpeakerTurns, serializeTranscriptExport, type TranscriptExportOptions } from './transcript-export'
import type { Segment } from './transcript'

const segments: Segment[] = [
	{ start: 125, stop: 350, speaker: 0, text: ' Hello <world> & "friends" ' },
	{ start: 360, stop: 725, speaker: 1, text: 'Second --> line' },
]

const options: TranscriptExportOptions = {
	content: 'transcript',
	showTimestamps: true,
	showSpeakers: true,
	speakerLabel: 'Speaker',
	title: 'Interview & notes',
	direction: 'ltr',
}

function serialize(format: Parameters<typeof serializeTranscriptExport>[0], overrides: Partial<TranscriptExportOptions> = {}, summary = 'A short summary.') {
	return serializeTranscriptExport(format, segments, summary, { ...options, ...overrides })
}

describe('tidy reaches the prose formats and leaves the machine formats alone', () => {
	const noisy: Segment[] = [
		{ start: 0, stop: 100, speaker: 0, text: '嗯,我們看到護城河 [laughter]' },
		{ start: 500, stop: 600, speaker: 0, text: '[applause]' },
	]
	const render = (format: Parameters<typeof serializeTranscriptExport>[0], tidy: boolean) =>
		serializeTranscriptExport(format, noisy, '', { ...options, content: 'transcript', showTimestamps: false, showSpeakers: false, tidy })

	it('off by default, so an export is unchanged until the user asks', () => {
		expect(render('normal', false)).toContain('嗯,我們看到護城河 [laughter]')
		expect(render('normal', false)).toContain('[applause]')
	})

	it('cleans the text when asked', () => {
		expect(render('normal', true)).toContain('我們看到護城河')
		expect(render('normal', true)).not.toContain('[laughter]')
		expect(render('normal', true)).not.toContain('嗯,')
	})

	it('drops a paragraph that was only a marker, rather than rendering it empty', () => {
		// The second segment is `[applause]` and nothing else. Left in, it becomes a blank
		// paragraph under a timestamp header, which reads as a transcription failure.
		expect(render('normal', true)).not.toContain('[applause]')
		expect(render('normal', true).split('\n\n')).toHaveLength(1)
	})

	it('markdown and html clean too', () => {
		expect(render('md', true)).not.toContain('[laughter]')
		expect(render('html', true)).not.toContain('[laughter]')
	})

	it('srt, vtt, json and csv are untouched by it', () => {
		// They exist to carry what the engine produced, cue for cue. Cleaning them would break the
		// one guarantee a subtitle file has.
		for (const format of ['srt', 'vtt', 'json', 'csv'] as const) {
			expect(render(format, true)).toContain('[applause]')
		}
	})
})

describe('mergeSpeakerTurns', () => {
	// Timings are centiseconds. 100 = one second.
	const turn = (start: number, stop: number, speaker: number | undefined, text: string) => ({ start, stop, speaker, text })

	it('joins what one speaker said without a break into a single paragraph', () => {
		const merged = mergeSpeakerTurns([turn(0, 100, 0, 'We looked at the moat'), turn(100, 220, 0, 'and it was wider than we thought.')])
		expect(merged).toHaveLength(1)
		expect(merged[0]).toEqual({ start: 0, stop: 220, speaker: 0, text: 'We looked at the moat and it was wider than we thought.' })
	})

	it('starts a new paragraph when the speaker changes', () => {
		const merged = mergeSpeakerTurns([turn(0, 100, 0, 'Why Coca-Cola?'), turn(100, 220, 1, 'Pricing power.')])
		expect(merged.map((s) => s.text)).toEqual(['Why Coca-Cola?', 'Pricing power.'])
		expect(merged.map((s) => s.speaker)).toEqual([0, 1])
	})

	it('starts a new paragraph after a silence, even within one speaker', () => {
		// Three seconds of nothing is a boundary the speaker themselves put there. Merging across
		// it would glue the end of one answer to the start of the next.
		const merged = mergeSpeakerTurns([turn(0, 100, 0, 'First answer.'), turn(400, 500, 0, 'Second answer.')])
		expect(merged).toHaveLength(2)
	})

	it('splits a monologue that runs past the character limit', () => {
		// Otherwise a two-hour lecture by one speaker becomes one chunk, which is the opposite
		// failure from the one this function fixes: too big to retrieve usefully.
		const long = Array.from({ length: 40 }, (_, i) => turn(i * 100, i * 100 + 100, 0, 'x'.repeat(100)))
		const merged = mergeSpeakerTurns(long, { maxChars: 500, maxGap: 200 })
		expect(merged.length).toBeGreaterThan(1)
		expect(Math.max(...merged.map((s) => s.text.length))).toBeLessThanOrEqual(500)
	})

	it('keeps the span of what it merged', () => {
		const merged = mergeSpeakerTurns([turn(125, 350, 0, 'a'), turn(350, 725, 0, 'b'), turn(725, 900, 0, 'c')])
		expect(merged[0].start).toBe(125)
		expect(merged[0].stop).toBe(900)
	})

	it('merges segments that carry no speaker at all', () => {
		// Diarization off is the common case, and it is the case that produced 196 one-line
		// paragraphs in a 784-line export.
		const merged = mergeSpeakerTurns([turn(0, 100, undefined, 'one'), turn(100, 200, undefined, 'two')])
		expect(merged).toHaveLength(1)
		expect(merged[0].text).toBe('one two')
	})

	it('trims each piece and joins with exactly one space', () => {
		const merged = mergeSpeakerTurns([turn(0, 100, 0, '  padded  '), turn(100, 200, 0, '  text  ')])
		expect(merged[0].text).toBe('padded text')
	})

	it('returns nothing for nothing', () => {
		expect(mergeSpeakerTurns([])).toEqual([])
	})
})

describe('the prose formats group a speaker turn, the machine formats do not', () => {
	// The existing cases above use two different speakers, so merging cannot change them: without
	// this block the wiring is untested and the formatter passes its own tests while every export
	// still comes out one fragment per segment.
	const sameSpeaker: Segment[] = [
		{ start: 0, stop: 100, speaker: 0, text: 'We looked at the moat' },
		{ start: 100, stop: 220, speaker: 0, text: 'and it was wider than we thought.' },
	]
	const render = (format: Parameters<typeof serializeTranscriptExport>[0]) =>
		serializeTranscriptExport(format, sameSpeaker, '', { ...options, content: 'transcript' })

	it('plain text makes one paragraph', () => {
		expect(render('normal')).toBe('00:00.000 --> 00:02.200 · Speaker 1\nWe looked at the moat and it was wider than we thought.')
	})

	it('markdown makes one paragraph', () => {
		expect(render('md')).toContain('We looked at the moat and it was wider than we thought.')
		expect(render('md').match(/\*\*00:/g)).toHaveLength(1)
	})

	it('html makes one article', () => {
		expect(render('html').match(/<article class="segment">/g)).toHaveLength(1)
	})

	it('srt keeps both cues', () => {
		expect(render('srt').match(/-->/g)).toHaveLength(2)
	})

	it('json keeps both rows', () => {
		expect(JSON.parse(render('json')).transcript).toHaveLength(2)
	})

	it('csv keeps both rows', () => {
		expect(render('csv').trim().split('\n')).toHaveLength(3)
	})
})

describe('provenance', () => {
	const provenance = {
		source: '/Users/someone/Documents/Vibe/talk-20261128-041842/audio.m4a',
		createdAt: '2026-11-28T04:18:42.000Z',
		language: 'zh',
		model: '/Users/someone/Library/Application Support/github.com.thewh1teagle.vibe/ggml-large-v3.bin',
	}

	it('markdown opens with YAML front matter naming where the text came from', () => {
		// The one thing every knowledge base reads and every Vibe export used to omit. Without it
		// a transcript in a corpus cannot be filtered by date, language or source at all.
		const head = serialize('md', { provenance }).split('\n\n')[0]
		expect(head).toBe(
			['---', 'title: "Interview & notes"', 'source: "audio.m4a"', 'transcribed: "2026-11-28T04:18:42.000Z"', 'language: "zh"', 'model: "ggml-large-v3.bin"', '---'].join(
				'\n',
			),
		)
	})

	it('keeps a link whole, host and all', () => {
		// The counterpart to the rule below. Shortening a path protects the user; shortening a URL
		// to its last slash-separated piece destroys the only part worth keeping.
		const out = serialize('md', { provenance: { source: 'https://example.com/watch?v=abc123' } })
		expect(out).toContain('source: "https://example.com/watch?v=abc123"')
	})

	it('names the file, never the path it sat in', () => {
		// An export gets shared. The record holds absolute paths under the user's home; the file
		// name carries the whole provenance value without carrying their directory layout.
		const out = serialize('md', { provenance })
		expect(out).not.toContain('/Users/someone')
		expect(out).not.toContain('Library/Application Support')
	})

	it('omits the block entirely when nothing is known', () => {
		// Not an empty `---\n---`. A header that is always there but sometimes hollow reads as
		// "this transcript has no source" rather than "nobody recorded one".
		expect(serialize('md')).not.toContain('---')
	})

	it('writes only the facts it actually has', () => {
		const out = serialize('md', { provenance: { language: 'zh' } })
		expect(out).toContain('language: "zh"')
		expect(out).not.toContain('source:')
		expect(out).not.toContain('transcribed:')
		expect(out).not.toContain('model:')
	})

	it('quotes values so a colon or a quote cannot break the block', () => {
		const out = serialize('md', { provenance: { source: 'a "quoted": name.wav' } })
		expect(out).toContain('source: "a \\"quoted\\": name.wav"')
	})

	it('reports the script it measured from the text', () => {
		// The one provenance field nobody has to supply: it is a property of the text, which the
		// serializer already holds. A corpus where half the files drifted to Simplified is a real
		// retrieval failure, and until this field existed nothing recorded that it had happened.
		const drifted: Segment[] = [
			{ start: 0, stop: 100, text: '我們看到最大的優勢是它可以年年漲價,消費者還是照買。' },
			{ start: 100, stop: 200, text: '那我们一样用一个生活化的例子来介绍,这样可能会比较好理解。' },
		]
		const out = serializeTranscriptExport('md', drifted, '', { ...options, content: 'transcript', provenance: { language: 'zh' } })
		expect(out).toContain('script: "mixed"')
	})

	it('adds no script field to a transcript with no Chinese in it', () => {
		// `undefined`, not a guess. An English export must not carry an opinion the text cannot
		// support -- the same rule the whole block follows.
		expect(serialize('md', { provenance: { language: 'en' } })).not.toContain('script:')
	})

	it('json carries the same facts in a source object', () => {
		const parsed = JSON.parse(serialize('json', { provenance }))
		expect(parsed.source).toEqual({
			source: 'audio.m4a',
			transcribed: '2026-11-28T04:18:42.000Z',
			language: 'zh',
			model: 'ggml-large-v3.bin',
		})
	})

	it('leaves the subtitle formats alone', () => {
		// srt and vtt have strict grammars and a front matter block would break every parser.
		expect(serialize('srt', { provenance })).not.toContain('source:')
		expect(serialize('vtt', { provenance })).not.toContain('source:')
	})
})

describe('serializeTranscriptExport', () => {
	it('serializes plain text with independently controlled metadata', () => {
		expect(serialize('normal')).toBe(
			'00:01.250 --> 00:03.500 · Speaker 1\nHello <world> & "friends"\n\n00:03.600 --> 00:07.250 · Speaker 2\nSecond --> line',
		)
		expect(serialize('normal', { showTimestamps: false })).not.toContain('00:01.250')
		expect(serialize('normal', { showSpeakers: false })).not.toContain('Speaker')
	})

	it('uses the names given to speakers everywhere a speaker is shown', () => {
		const named = { speakerNames: { 0: 'Jim', 1: '  ' } }
		expect(serialize('normal', named)).toBe(
			'00:01.250 --> 00:03.500 · Jim\nHello <world> & "friends"\n\n00:03.600 --> 00:07.250 · Speaker 2\nSecond --> line',
		)
		expect(serialize('vtt', named)).toContain('[Jim] Hello')
		expect(serialize('md', named)).toContain('· Jim**')
		expect(serialize('html', named)).toContain('· Jim</div>')
		expect(JSON.parse(serialize('json', named))).toHaveProperty('transcript.0', {
			start: 1.25,
			stop: 3.5,
			speaker: 1,
			speakerName: 'Jim',
			text: 'Hello <world> & "friends"',
		})
		expect(JSON.parse(serialize('json', named))).not.toHaveProperty('transcript.1.speakerName')
		expect(serialize('csv', named)).toContain('"transcript","00:00:01.250","00:00:03.500","Jim","Hello')
		expect(serialize('csv', named)).toContain('"00:00:07.250","2","Second')
		expect(serialize('normal', { ...named, showSpeakers: false })).not.toContain('Jim')
	})

	it('makes transcript, summary, and both explicit', () => {
		expect(serialize('normal', { content: 'summary' })).toBe('A short summary.')
		const both = serialize('normal', { content: 'both' })
		expect(both).toContain('Transcript\n\n00:01.250')
		expect(both).toContain('\n\nSummary\n\nA short summary.')
	})

	it('serializes Markdown with document and section headings', () => {
		const markdown = serialize('md', { content: 'both' })
		expect(markdown).toContain('# Interview & notes')
		expect(markdown).toContain('## Transcript')
		expect(markdown).toContain('**00:01.250 --> 00:03.500 · Speaker 1**')
		expect(markdown).toContain('## Summary')
	})

	it('keeps required SRT timing when display timestamps are disabled', () => {
		const srt = serialize('srt', { showTimestamps: false, showSpeakers: false, content: 'both' })
		expect(srt).toContain('1\n00:00:01,250 --> 00:00:03,500\nHello <world> & "friends"')
		expect(srt).not.toContain('[Speaker')
		expect(srt).toContain('NOTE Summary\nA short summary.')
		expect(srt).toContain('Second -> line')
	})

	it('writes a valid VTT header, timed cues, and summary note', () => {
		const vtt = serialize('vtt', { content: 'both' })
		expect(vtt).toMatch(/^WEBVTT\n\n/)
		expect(vtt).toContain('00:01.250 --> 00:03.500\n[Speaker 1] Hello')
		expect(vtt).toContain('NOTE Summary\nA short summary.')
	})

	it('escapes HTML data and applies direction without mounting DOM', () => {
		const html = serialize('html', { content: 'both', direction: 'rtl', theme: 'dark' }, 'Summary <script>alert(1)</script>')
		expect(html).toContain('<!doctype html>')
		expect(html).toContain('<html dir="rtl">')
		expect(html).toContain('<main class="html printable" dir="rtl">')
		expect(html).toContain('background:#181818')
		expect(html).toContain('\u206600:01.250 --&gt; 00:03.500\u2069')
		expect(html).toContain('<title>Interview &amp; notes</title>')
		expect(html).toContain('Hello &lt;world&gt; &amp; &quot;friends&quot;')
		expect(html).toContain('Summary &lt;script&gt;alert(1)&lt;/script&gt;')
		expect(html).not.toContain('<script>alert(1)</script>')
	})

	it('includes only selected JSON fields and converts timing to seconds', () => {
		const json = JSON.parse(serialize('json', { content: 'both', showTimestamps: true, showSpeakers: false }))
		expect(json).toEqual({
			direction: 'ltr',
			title: 'Interview & notes',
			transcript: [
				{ start: 1.25, stop: 3.5, text: 'Hello <world> & "friends"' },
				{ start: 3.6, stop: 7.25, text: 'Second --> line' },
			],
			summary: 'A short summary.',
		})
		expect(JSON.parse(serialize('json', { content: 'summary' }))).not.toHaveProperty('transcript')
		expect(JSON.parse(serialize('json', { showTimestamps: false }))).not.toHaveProperty('transcript.0.start')
		expect(JSON.parse(serialize('json', { showSpeakers: true }))).toHaveProperty('transcript.0.speaker', 1)
	})

	it('uses a stable CSV schema with optional timing and speaker columns', () => {
		const csv = serialize('csv', { content: 'both' })
		expect(csv.split('\n')[0]).toBe('content,start,end,speaker,text')
		expect(csv).toContain('"transcript","00:00:01.250","00:00:03.500","1","Hello <world> & ""friends"""')
		expect(csv).toContain('"summary","","","","A short summary."')
		const compact = serialize('csv', { showTimestamps: false, showSpeakers: false })
		expect(compact.split('\n')[0]).toBe('content,text')
	})

	it.each(['docx', 'pdf'] as const)('provides an accurate %s text approximation', (format) => {
		const preview = serialize(format, { content: 'both', showSpeakers: false })
		expect(preview).toBe(
			'Interview & notes\n\nTranscript\n\n00:01.250 --> 00:03.500\nHello <world> & "friends"\n\n00:03.600 --> 00:07.250\nSecond --> line\n\nSummary\n\nA short summary.',
		)
	})

	it('handles an unavailable summary deterministically', () => {
		expect(serializeTranscriptExport('normal', segments, undefined, { ...options, content: 'summary' })).toBe('')
		expect(JSON.parse(serializeTranscriptExport('json', segments, undefined, { ...options, content: 'summary' }))).toHaveProperty('summary', '')
	})
})

describe('CSV formula injection', () => {
	// Transcript text is untrusted by construction: it is whatever was said, or whatever the model
	// produced from it. Quoting keeps a comma from breaking the column; it does nothing about a
	// spreadsheet evaluating the cell.
	const dangerous: Segment[] = [
		{ start: 0, stop: 100, text: '=cmd|\' /c calc\'!A1' },
		{ start: 100, stop: 200, text: '+1+1' },
		{ start: 200, stop: 300, text: '-2-2' },
		{ start: 300, stop: 400, text: '@SUM(A1)' },
		{ start: 400, stop: 500, text: 'An ordinary line = with an equals sign inside' },
	]

	it('neutralises a leading formula character and leaves other text alone', () => {
		const csv = serializeTranscriptExport('csv', dangerous, '', { ...options, showSpeakers: false })
		// Not `.at(-1)`. This tsconfig sets lib to ES2020 and `.at` is ES2022. It type-checked
		// here and failed on a CI runner with the same TypeScript version, so it was resolving
		// through a lib some dependency happened to pull in.
		const cells = csv
			.split('\n')
			.slice(1)
			.map((line) => {
				const parts = line.split(',')
				return parts[parts.length - 1]
			})
		expect(cells).toEqual([
			`"'=cmd|' /c calc'!A1"`,
			`"'+1+1"`,
			`"'-2-2"`,
			`"'@SUM(A1)"`,
			`"An ordinary line = with an equals sign inside"`,
		])
	})
})

describe('timestamp formatting', () => {
	it('rounds a fractional centisecond instead of padding it', () => {
		// `padStart` on a float printed `00:00:01,234.55999999999995`, which no parser accepts.
		// Nothing produces fractions today, so this is the guard, not a repro of a live failure.
		const fractional: Segment[] = [{ start: 123.456, stop: 200, text: 'x' }]
		const srt = serializeTranscriptExport('srt', fractional, '', options)
		expect(srt).toContain('00:00:01,235')
		expect(srt).not.toMatch(/\d{3}\.\d/)
	})
})
