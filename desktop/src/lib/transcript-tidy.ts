/**
 * The deterministic half of transcript cleaning: no model, no network, no judgement calls.
 *
 * ASR output carries three kinds of noise that cost nothing to lose and a lot to keep. Bracketed
 * non-speech markers, standalone interjections, and the degenerate loops whisper falls into on
 * silence. A knowledge base ingesting the raw text spends its context on them and retrieves them
 * as if they were content.
 *
 * What this deliberately does **not** do is anything that needs to understand the sentence.
 * Pronoun resolution, speaker attribution and proper-noun repair all need a model, and a wrong
 * removal here is a silent content loss -- worse than noise, because nobody can see it happened.
 * Every rule below is anchored to a delimiter for that reason.
 */

/**
 * Bracketed markers whisper writes for things nobody said.
 *
 * An allowlist, not "anything in brackets": a bracketed aside is real speech, and deleting it
 * would take the speaker's own words with it.
 */
const NON_SPEECH =
	/[[(（【]\s*(?:laughter|laughs|laughing|applause|clapping|music|silence|inaudible|unintelligible|crosstalk|background noise|noise|笑聲|笑声|笑|音樂|音乐|掌聲|掌声|鼓掌|靜音|静音|聽不清|听不清|雜音|杂音|無聲|无声)\s*[\])）】]/giu

/**
 * Interjections that carry nothing when they stand alone between delimiters.
 *
 * `啊`, `那個` and `就是` are deliberately absent. `啊` is a sentence-final particle (`好啊`),
 * `那個` is also a demonstrative (`那個公司`), and `就是` is also a copula -- each of them is
 * sometimes a filler and sometimes the meaning, and no delimiter rule can tell which. Leaving a
 * filler in costs a few characters; removing a word the speaker meant cannot be detected later.
 */
const FILLERS = ['嗯', '呃', '欸', '唉', '哦', '喔', '誒', '呐', 'um', 'uhm', 'uh', 'erm', 'err', 'mm', 'hmm', 'mhm', 'ehm']

/** Delimiters a standalone filler has to sit between: punctuation, whitespace, or an end. */
const FILLER_PATTERN = new RegExp(
	`(^|[\\s,，、。.!?！？;；:：~—–-])(?:${FILLERS.join('|')})+(?=$|[\\s,，、。.!?！？;；:：~—–-])`,
	'giu',
)

/**
 * How many identical consecutive sentences it takes before they are treated as a decoder loop.
 *
 * Four, not two. A person really does say "不行,不行,不行" for emphasis, and collapsing that would
 * be editing what they said. A whisper loop over silence repeats the same clause tens of times,
 * so the threshold separates the two cases without having to guess at intent.
 */
const LOOP_RUN = 4

/** Sentence-ish pieces, keeping the delimiter that ended each one. */
function sentences(text: string): string[] {
	return text.match(/[^。．.!?！？\n]+[。．.!?！？\n]*/gu) ?? []
}

/** Collapse a run of `LOOP_RUN` or more identical consecutive sentences to a single one. */
function collapseLoops(text: string): string {
	const pieces = sentences(text)
	const out: string[] = []
	let index = 0
	while (index < pieces.length) {
		const key = pieces[index].trim()
		let end = index + 1
		while (end < pieces.length && pieces[end].trim() === key) end += 1
		const run = end - index
		out.push(run >= LOOP_RUN && key ? pieces[index] : pieces.slice(index, end).join(''))
		index = end
	}
	return out.join('')
}

/**
 * Remove what nobody said, and collapse what the decoder said too many times.
 *
 * Idempotent: running it twice gives the same string, so an export that is tidied and re-tidied
 * does not drift.
 */
export function tidyTranscript(text: string): string {
	return collapseLoops(text)
		.replace(NON_SPEECH, ' ')
		.replace(FILLER_PATTERN, '$1')
		.replace(/[ \t]{2,}/g, ' ')
		.replace(/\s+([,，、。.!?！？;；:：])/gu, '$1')
		.replace(/([,，、;；:：])(?=[,，、。.!?！？;；:：])/gu, '')
		.replace(/^[\s,，、;；:：]+/u, '')
		.trim()
}
