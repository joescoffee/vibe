import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { toDocx } from './docx'
import type { Segment } from './transcript'

/**
 * A docx is a zip of XML, so the only way to know what it says is to open it. A test asserting
 * "a file was produced" would have passed while every paragraph was still one whisper segment,
 * which is exactly the defect this covers.
 */
async function documentXml(segments: Segment[]) {
	const blob = await toDocx('Turns', segments, 'ltr', 'Speaker', { content: 'transcript', showTimestamps: true, showSpeakers: true })
	const zip = await JSZip.loadAsync(await blob.arrayBuffer())
	const entry = zip.file('word/document.xml')
	if (!entry) throw new Error('the docx carries no word/document.xml, so nothing here can be checked')
	return entry.async('string')
}

describe('speaker turns reach the docx', () => {
	it('writes one turn as one run of text', async () => {
		const xml = await documentXml([
			{ start: 0, stop: 100, text: 'We looked at the moat', speaker: 0 },
			{ start: 100, stop: 220, text: 'and it was wider than we thought.', speaker: 0 },
		])
		// One `<w:t>` holding the whole sentence. Two separate runs would mean the segments were
		// still written as two paragraphs, which is what markdown stopped doing and docx had not.
		expect(xml).toContain('>We looked at the moat and it was wider than we thought.<')
	})

	it('still keeps two speakers in their own runs', async () => {
		// The guard against over-merging: without it the test above is satisfied by a function
		// that collapses the entire transcript into one paragraph.
		const xml = await documentXml([
			{ start: 0, stop: 100, text: 'Why Coca-Cola?', speaker: 0 },
			{ start: 100, stop: 220, text: 'Pricing power.', speaker: 1 },
		])
		expect(xml).toContain('>Why Coca-Cola?<')
		expect(xml).toContain('>Pricing power.<')
		expect(xml).not.toContain('>Why Coca-Cola? Pricing power.<')
	})
})
