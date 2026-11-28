import { describe, expect, it } from 'vitest'
import { detectScript, scriptCounts } from './script-mix'

describe('the character tables', () => {
	it('share no character, because the lookup tries Simplified first', () => {
		// 值, 理, 行 and 近 were in the first draft of both lists -- they are written identically in
		// the two scripts. Because `detectScript` tests Simplified membership first, every one of
		// them would have counted as Simplified and biased the verdict against Traditional text.
		// This is the guard that stopped that, so it stays even though the lists look obviously
		// fine by eye: they looked fine by eye the first time too.
		const traditional = '們個這來國會時說對為過沒還點開問題發當實現經樣應門車馬鳥書長風飛漢語學習'
		const simplified = '们个这来国会时说对为过没还点开问题发当实现经样应门车马鸟书长风飞汉语学习'
		for (const character of traditional) expect(scriptCounts(character)).toEqual({ simplified: 0, traditional: 1 })
		for (const character of simplified) expect(scriptCounts(character)).toEqual({ simplified: 1, traditional: 0 })
	})
})

describe('detectScript', () => {
	it('calls a consistent transcript by its script', () => {
		expect(detectScript('我們看到最大的優勢是它可以年年漲價,消費者還是照買。')).toBe('traditional')
		expect(detectScript('我们看到最大的优势是它可以年年涨价,消费者还是照买。')).toBe('simplified')
	})

	it('reports the real specimen as mixed', () => {
		// The opening of the document that prompted this work is Traditional and its body is
		// Simplified -- the exact drift a decoder seed loses hold of over a long recording, and the
		// thing nothing in this app measured until now.
		const opening = '不管你平常有沒有在深入研究,你很可能都動過這個念頭,想幫自己或團隊做一個第二大腦。'
		const body = '那我们一样用一个生活化的例子来介绍,这样可能会比较好理解。假设你是一位价值投资人。'
		expect(detectScript(opening + body)).toBe('mixed')
	})

	it('returns undefined when there is no Chinese to judge', () => {
		// Not `'traditional'`. An English transcript and a transcript nobody measured must not
		// produce the same metadata, which is the whole reason this returns a fourth value.
		expect(detectScript('An English transcript about moats and pricing power.')).toBeUndefined()
		expect(detectScript('')).toBeUndefined()
	})

	it('tolerates a quotation in the other script at transcript length', () => {
		// A Traditional transcript naming a Simplified book title is consistent, not mixed. The
		// test has to be transcript-length to mean anything: measured, the same quotation sits at
		// 21.4% of the distinctive characters in one sentence and 9.7% in one paragraph, both of
		// which this reports as mixed and should. In a real recording of a few thousand
		// characters it is a fraction of a percent, which is the case being pinned here.
		const paragraph =
			'我們討論了護城河、定價權與經營優勢,也談到資產負債表上的現金部位。他說這個產業的競爭者很難進來,因為品牌本身就是門檻。學習這套方法需要時間,問題在於多數人沒有耐心。'
		const transcript = paragraph.repeat(6) + '他引用了一本叫做《经济学》的书。'
		expect(detectScript(transcript)).toBe('traditional')
	})

	it('still reports a short sample that really is mixed', () => {
		// The flip side, so the tolerance cannot be read as "short texts are never mixed". Three
		// Simplified characters against eleven Traditional is a drift, not a quotation.
		expect(detectScript('我們討論了護城河、定價權、經營優勢與資產負債,他引用了一本叫做《经济学》的书。')).toBe('mixed')
	})

	it('counts only the characters that distinguish the scripts', () => {
		// Shared characters carry no signal, so a sentence of them is unjudgeable rather than
		// arbitrarily assigned.
		expect(detectScript('天地日月水火山石')).toBeUndefined()
	})
})
