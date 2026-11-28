import { describe, expect, it } from 'vitest'
import { tidyTranscript } from './transcript-tidy'

describe('what it removes', () => {
	it('drops bracketed markers for things nobody said', () => {
		expect(tidyTranscript('我們看到護城河 [laughter] 而且它很寬。')).toBe('我們看到護城河 而且它很寬。')
		expect(tidyTranscript('接下來(笑)請下一位。')).toBe('接下來 請下一位。')
		expect(tidyTranscript('He said [applause] thank you.')).toBe('He said thank you.')
	})

	it('drops a standalone interjection', () => {
		expect(tidyTranscript('嗯,我們當年買可口可樂。')).toBe('我們當年買可口可樂。')
		expect(tidyTranscript('So um the moat is wider.')).toBe('So the moat is wider.')
		expect(tidyTranscript('嗯 呃 我想說的是')).toBe('我想說的是')
	})

	it('cannot reach a mid-sentence Chinese filler, and that is the deterministic limit', () => {
		// `所以呃它的...` has no delimiter around 呃, and Chinese does not space its words, so the
		// delimiter rule misses what is actually the commonest case in Chinese speech. Dropping the
		// anchor would also delete 嗯 used as an answer -- `嗯。` on its own means yes -- and 哦 as
		// a sentence-final particle. That needs a model reading the sentence, which is the second
		// cleaning stage, not this one. Asserted rather than left unsaid: a limit nobody wrote
		// down is a limit someone later mistakes for a bug, or worse, for coverage.
		expect(tidyTranscript('所以呃它的定價權很強。')).toBe('所以呃它的定價權很強。')
	})

	it('collapses a decoder loop', () => {
		// Whisper over silence repeats one clause tens of times. This is the single biggest waste
		// of a knowledge base's context in a long recording.
		const looped = '請訂閱我的頻道。'.repeat(20)
		expect(tidyTranscript(looped)).toBe('請訂閱我的頻道。')
	})

	it('is idempotent', () => {
		// An export that gets tidied twice must not keep eroding.
		const once = tidyTranscript('嗯,[笑]我們看到 護城河。')
		expect(tidyTranscript(once)).toBe(once)
	})
})

describe('what it must not touch', () => {
	// The known-bad half. Every case here is a word a speaker meant, which a looser rule would
	// delete silently -- and a silent deletion cannot be noticed later, which is why these
	// matter more than the cases above.
	it('keeps a sentence-final particle', () => {
		expect(tidyTranscript('好啊,我們繼續。')).toBe('好啊,我們繼續。')
	})

	it('keeps 那個 as a demonstrative', () => {
		expect(tidyTranscript('那個公司的護城河很深。')).toBe('那個公司的護城河很深。')
	})

	it('keeps 就是 as a copula', () => {
		expect(tidyTranscript('答案就是定價權。')).toBe('答案就是定價權。')
	})

	it('keeps an interjection that is part of a longer word', () => {
		expect(tidyTranscript('嗯哼,他同意了。')).toBe('嗯哼,他同意了。')
	})

	it('keeps a bracketed aside, because that is real speech', () => {
		expect(tidyTranscript('他說(在括號裡的補充)然後繼續。')).toBe('他說(在括號裡的補充)然後繼續。')
	})

	it('keeps a deliberate triple repetition', () => {
		// Three is emphasis a person chose. Collapsing it would be editing what they said, so the
		// loop threshold sits above it on purpose.
		expect(tidyTranscript('不行。不行。不行。')).toBe('不行。不行。不行。')
	})

	it('leaves clean text exactly as it was', () => {
		const clean = '巴菲特在一九七二年買下喜詩糖果,因為它有定價權。'
		expect(tidyTranscript(clean)).toBe(clean)
	})
})
