import { describe, expect, it } from 'vitest'
import {
	DEFAULT_REPAIR_LIMITS,
	applyRepairs,
	changedLines,
	editsWithin,
	judgeRepair,
	numberedLines,
	parseNumberedLines,
	repairTally,
	type RepairVerdict,
} from './transcript-repair'
import type { Segment } from './transcript'

function segment(text: string, start = 0, stop = 100, speaker?: number): Segment {
	return speaker === undefined ? { start, stop, text } : { start, stop, text, speaker }
}

describe('numberedLines', () => {
	it('numbers from one', () => {
		expect(numberedLines(['甲', '乙'])).toBe('1\t甲\n2\t乙')
	})

	it('flattens a line that contains a newline, so one segment stays one line', () => {
		expect(numberedLines(['前段\n  後段'])).toBe('1\t前段 後段')
	})
})

describe('parseNumberedLines', () => {
	it('accepts the separators a model actually produces', () => {
		const output = ['1\t一', '2. 二', '3) 三', '4: 四', '5、五', '6 六'].join('\n')
		expect([...parseNumberedLines(output, 6).entries()]).toEqual([
			[1, '一'],
			[2, '二'],
			[3, '三'],
			[4, '四'],
			[5, '五'],
			[6, '六'],
		])
	})

	it('ignores a fenced block and any prose around the list', () => {
		const output = ['Here are the repaired lines:', '```', '1. 一', '```', 'Let me know if you need anything else.'].join('\n')
		expect(parseNumberedLines(output, 1).get(1)).toBe('一')
	})

	it('drops a number outside the range it was given', () => {
		const lines = parseNumberedLines('1. 一\n2. 二\n7. 七', 2)
		expect([...lines.keys()]).toEqual([1, 2])
	})

	it('drops a number that arrives twice with two different texts rather than picking one', () => {
		const lines = parseNumberedLines('1. 一\n1. 壹', 1)
		expect(lines.has(1)).toBe(false)
	})

	it('keeps a number repeated with identical text', () => {
		expect(parseNumberedLines('1. 一\n1. 一', 1).get(1)).toBe('一')
	})

	it('drops a bare number, leaving the original in place', () => {
		expect(parseNumberedLines('1', 1).has(1)).toBe(false)
	})
})

describe('editsWithin', () => {
	it('is true for identical text at any budget', () => {
		expect(editsWithin('同樣的句子', '同樣的句子', 0)).toBe(true)
	})

	it('counts one substitution as one edit', () => {
		expect(editsWithin('檢索增強生城', '檢索增強生成', 1)).toBe(true)
	})

	it('refuses three edits on a budget of one', () => {
		expect(editsWithin('檢索增強生城', '檢索增強的生成果', 1)).toBe(false)
	})

	it('refuses any difference on a budget of zero', () => {
		expect(editsWithin('甲', '乙', 0)).toBe(false)
	})

	it('counts one CJK character as one edit, not its bytes', () => {
		expect(editsWithin('增強', '增強式', 1)).toBe(true)
	})

	it('counts an astral character as one edit', () => {
		expect(editsWithin('好啊', '好啊🙂', 1)).toBe(true)
	})

	it('answers a long pair cheaply, because a length gap past the budget needs no table', () => {
		expect(editsWithin('一'.repeat(20_000), '二'.repeat(40_000), 3)).toBe(false)
	})
})

describe('judgeRepair', () => {
	it('accepts a one-character term repair', () => {
		expect(judgeRepair('我們來談檢索增強生城', '我們來談檢索增強生成')).toBe('accepted')
	})

	it('reports a line the model left alone', () => {
		expect(judgeRepair('沒有問題', '沒有問題')).toBe('unchanged')
	})

	it('treats trailing whitespace as unchanged', () => {
		expect(judgeRepair('沒有問題', '  沒有問題  ')).toBe('unchanged')
	})

	it('reports a line the model never returned', () => {
		expect(judgeRepair('沒有問題', undefined)).toBe('missing')
	})

	it('refuses a blank line', () => {
		expect(judgeRepair('沒有問題', '   ')).toBe('empty')
	})

	it('refuses a translation, and names length as the reason', () => {
		// The reason matters more than the refusal here: both this and `rewrite` keep the original,
		// and the difference between "the model is translating" and "the model mis-heard" is the
		// only thing in the report that tells a user whether to change models or change prompts.
		expect(judgeRepair('我們來談檢索增強生成', "Let's talk about retrieval-augmented generation")).toBe('length')
	})

	it('refuses an added clause that stays inside the length bound', () => {
		// 9 characters to 13 is a ratio of 1.44, under the 1.5 bound, so only the edit budget of
		// floor(9 * 0.25) = 2 refuses these four insertions. A 14-character version is refused one
		// step earlier, by length -- which is how the two checks divide the work.
		expect(judgeRepair('檢索增強生成很重要', '檢索增強生成很重要，很重要')).toBe('rewrite')
		expect(judgeRepair('檢索增強生成很重要', '檢索增強生成很重要，值得深入')).toBe('length')
	})

	it('refuses a Traditional-to-Simplified conversion that is small enough to pass every other check', () => {
		// The load-bearing case for the script guard, and the only one. 們 -> 们 is a single edit
		// inside a budget of two and leaves the length identical, so without `detectScript` this
		// line is accepted and the transcript quietly starts drifting script mid-file -- the exact
		// failure the script measurement was added to surface. Removing the guard must turn this
		// test red and no other.
		const original = '我們談語意搜尋的問題'
		const candidate = '我们談語意搜尋的問題'
		expect([...candidate].length).toBe([...original].length)
		expect(editsWithin(original, candidate, Math.floor([...original].length * DEFAULT_REPAIR_LIMITS.maxChangeRatio))).toBe(true)
		expect(judgeRepair(original, candidate)).toBe('script')
	})

	it('allows a repair that adds no script evidence either way', () => {
		expect(judgeRepair('談檢索增強生城', '談檢索增強生成')).toBe('accepted')
	})

	it('refuses to replace an empty original, which has no length to measure against', () => {
		expect(judgeRepair('', '補上一句話')).toBe('length')
	})

	it('honours a stricter change ratio', () => {
		const strict = { ...DEFAULT_REPAIR_LIMITS, maxChangeRatio: 0 }
		// floor(10 * 0) is 0, and the floor of one edit still applies, so a single slip is repairable
		// at any ratio while two are not.
		expect(judgeRepair('我們來談檢索增強生城', '我們來談檢索增強生成', strict)).toBe('accepted')
		expect(judgeRepair('我們來談檢索增強生城果', '我們來談檢索增強生成和', strict)).toBe('rewrite')
	})
})

describe('applyRepairs', () => {
	const segments = [segment('我們來談檢索增強生城', 0, 250, 0), segment('它的重點是先找資料', 250, 480, 1), segment('沒有問題', 480, 600, 1)]

	it('keeps every timestamp and speaker, replacing only the accepted text', () => {
		const outcome = applyRepairs(segments, ['1. 我們來談檢索增強生成', '2. 它的重點是先找資料', '3. 沒有問題'].join('\n'))
		expect(outcome.segments).toEqual([
			{ start: 0, stop: 250, text: '我們來談檢索增強生成', speaker: 0 },
			{ start: 250, stop: 480, text: '它的重點是先找資料', speaker: 1 },
			{ start: 480, stop: 600, text: '沒有問題', speaker: 1 },
		])
		expect(outcome.verdicts).toEqual<RepairVerdict[]>(['accepted', 'unchanged', 'unchanged'])
		expect(outcome.accepted).toBe(1)
		expect(outcome.rejected).toBe(0)
	})

	it('returns the original transcript when the model translates all of it', () => {
		const translated = ["1. Let's talk about retrieval-augmented generation", '2. The point is to find the material first', '3. No problem'].join('\n')
		const outcome = applyRepairs(segments, translated)
		expect(outcome.segments).toEqual(segments)
		expect(outcome.accepted).toBe(0)
		expect(outcome.rejected).toBe(3)
		expect(repairTally(outcome.verdicts).length).toBe(3)
	})

	it('returns the original transcript when the model answers with nothing usable', () => {
		const outcome = applyRepairs(segments, 'I am sorry, I cannot help with that.')
		expect(outcome.segments).toEqual(segments)
		expect(outcome.accepted).toBe(0)
		expect(outcome.rejected).toBe(0)
		expect(repairTally(outcome.verdicts).missing).toBe(3)
	})

	it('keeps the lines that passed when the model loses one', () => {
		const outcome = applyRepairs(segments, ['1. 我們來談檢索增強生成', '3. 沒有問題'].join('\n'))
		expect(outcome.segments[0].text).toBe('我們來談檢索增強生成')
		expect(outcome.segments[1].text).toBe('它的重點是先找資料')
		expect(outcome.verdicts[1]).toBe('missing')
	})

	it('counts every verdict exactly once', () => {
		const outcome = applyRepairs(segments, ['1. 我們來談檢索增強生成', '2. 它的重點是先去找到那些資料來源', '3. 沒有問題'].join('\n'))
		const tally = repairTally(outcome.verdicts)
		expect(Object.values(tally).reduce((sum, count) => sum + count, 0)).toBe(segments.length)
		expect(tally.accepted + tally.unchanged + tally.missing + outcome.rejected).toBe(segments.length)
	})

	it('does not alias the input segments', () => {
		const input = [segment('沒有問題')]
		const outcome = applyRepairs(input, '1. 沒有問題')
		expect(outcome.segments[0]).not.toBe(input[0])
	})
})

describe('changedLines', () => {
	const segments = [segment('一', 0, 100), segment('二', 100, 200), segment('三', 200, 300)]

	it('lists only the lines that differ, with where to find each one', () => {
		const repaired = [segment('一', 0, 100), segment('貳', 100, 200), segment('三', 200, 300)]

		expect(changedLines(segments, repaired)).toEqual([{ index: 1, start: 100, before: '二', after: '貳' }])
	})

	it('is empty when the repair changed nothing, so the review screen can say so', () => {
		expect(changedLines(segments, segments)).toEqual([])
	})

	it('treats a short repair as no change for the lines it does not reach, rather than as a deletion', () => {
		// `applyRepairs` cannot produce this, but a record edited by hand or written by an older
		// build can, and reading a missing line as "this line becomes empty" would offer the user a
		// repair that silently deletes text.
		expect(changedLines(segments, [segment('壹', 0, 100)])).toEqual([{ index: 0, start: 0, before: '一', after: '壹' }])
	})
})
