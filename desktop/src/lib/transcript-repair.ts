import { detectScript } from './script-mix'
import type { Segment } from './transcript'

/**
 * Letting a model repair ASR errors in a transcript, without letting it rewrite the transcript.
 *
 * Every other AI task here produces something new -- a summary, an answer, a cleaned-up dictation --
 * so a bad answer is merely a bad answer. This one edits the record of what was said, which is the
 * one thing in the app a user has to be able to trust. A model that silently translates a line,
 * drops a sentence it judged redundant, converts Traditional characters to Simplified or returns
 * nine lines for ten is not repairing anything, and no prompt makes that impossible.
 *
 * So the model's output is a *proposal*, judged line by line here before any of it is kept:
 *
 * - the exchange is numbered, so a line can only ever replace the line it was numbered with;
 * - a proposal far longer or shorter than its original is a rewrite, not a repair;
 * - a proposal that differs by more than `maxChangeRatio` of the original's characters likewise;
 * - a proposal whose Chinese script differs from the original's is a conversion, which is the one
 *   thing `detectScript` exists to *measure* rather than guess at;
 * - a missing, empty, duplicated or unparsable line keeps the original.
 *
 * Rejection is the default: a verdict other than `accepted` leaves that segment exactly as it was.
 * This is what makes a small local model an acceptable default -- a weak model proposes worse
 * repairs and more of them are rejected, which costs quality, never fidelity.
 *
 * Nothing in this file touches the stored transcript. The caller keeps the result beside the
 * original (`repairedSegments`), never over it.
 */

export interface RepairLimits {
	/** A proposal may be at most this many times its original's length, and at least its inverse. */
	maxLengthRatio: number
	/** Share of the original's characters a proposal may change. */
	maxChangeRatio: number
}

export const DEFAULT_REPAIR_LIMITS: RepairLimits = { maxLengthRatio: 1.5, maxChangeRatio: 0.25 }

/** Why a proposal was kept or refused. Everything but `accepted` keeps the original text. */
export type RepairVerdict =
	/** The proposal replaced the original. */
	| 'accepted'
	/** The model returned the line unchanged. */
	| 'unchanged'
	/** No line came back with this number, or two did and they disagreed. */
	| 'missing'
	/** The line came back blank. */
	| 'empty'
	/** Too much longer or shorter than the original. */
	| 'length'
	/** Within the length bound but too many characters differ. */
	| 'rewrite'
	/** Traditional became Simplified, or the reverse. */
	| 'script'

/** The prompt payload: one line per segment, numbered from 1. */
export function numberedLines(texts: string[]): string {
	return texts.map((text, index) => `${index + 1}\t${text.replace(/\s*\n\s*/g, ' ').trim()}`).join('\n')
}

/**
 * Read the model's numbered lines back.
 *
 * Tolerant about the separator (`1.`, `1)`, `1:`, `1、`, a tab or a space) and about anything the
 * model said around the list, because the cost of a strict parse here is a repair silently not
 * applied. Strict about identity: a number outside the range is dropped, and a number that arrives
 * twice with two different texts is dropped as well rather than resolved by a guess.
 */
export function parseNumberedLines(output: string, count: number): Map<number, string> {
	const lines = new Map<number, string>()
	const ambiguous = new Set<number>()
	for (const raw of output.split('\n')) {
		const line = raw.replace(/^\s*```[a-z]*\s*$/i, '').trim()
		if (!line) continue
		const match = /^(\d{1,6})\s*(?:[.)\]:：、>-]|\t)?\s+(.*)$/.exec(line) ?? /^(\d{1,6})\s*[.)\]:：、>-]\s*(.*)$/.exec(line)
		if (!match) continue
		const index = Number(match[1])
		if (!Number.isInteger(index) || index < 1 || index > count) continue
		const text = match[2].trim()
		if (ambiguous.has(index)) continue
		const seen = lines.get(index)
		if (seen !== undefined && seen !== text) {
			lines.delete(index)
			ambiguous.add(index)
			continue
		}
		lines.set(index, text)
	}
	return lines
}

/**
 * Whether `a` can be turned into `b` within `budget` single-character edits.
 *
 * A banded Levenshtein, because the question is never "how different are these" but "is this
 * difference small enough", and the band makes the answer cost O(n · budget) instead of O(n · m).
 * Counts code points, so one CJK character or emoji is one edit.
 */
export function editsWithin(a: string, b: string, budget: number): boolean {
	if (a === b) return true
	if (budget < 1) return false
	const first = [...a]
	const second = [...b]
	if (Math.abs(first.length - second.length) > budget) return false
	const unreachable = budget + 1
	let previous = new Array<number>(second.length + 1)
	for (let column = 0; column <= second.length; column++) previous[column] = column <= budget ? column : unreachable
	for (let row = 1; row <= first.length; row++) {
		const current = new Array<number>(second.length + 1).fill(unreachable)
		if (row <= budget) current[0] = row
		const from = Math.max(1, row - budget)
		const to = Math.min(second.length, row + budget)
		for (let column = from; column <= to; column++) {
			const substitution = previous[column - 1] + (first[row - 1] === second[column - 1] ? 0 : 1)
			const deletion = previous[column] + 1
			const insertion = current[column - 1] + 1
			current[column] = Math.min(substitution, deletion, insertion, unreachable)
		}
		let best = unreachable
		for (let column = Math.max(0, from - 1); column <= to; column++) best = Math.min(best, current[column])
		if (best > budget) return false
		previous = current
	}
	return previous[second.length] <= budget
}

/** The verdict on one proposal. `undefined` means the model returned nothing for this line. */
export function judgeRepair(original: string, candidate: string | undefined, limits: RepairLimits = DEFAULT_REPAIR_LIMITS): RepairVerdict {
	if (candidate === undefined) return 'missing'
	const proposal = candidate.trim()
	const current = original.trim()
	if (proposal === current) return 'unchanged'
	if (!proposal) return 'empty'
	const originalLength = [...current].length
	const proposalLength = [...proposal].length
	if (originalLength === 0) return 'length'
	if (proposalLength > originalLength * limits.maxLengthRatio || originalLength > proposalLength * limits.maxLengthRatio) return 'length'
	const before = detectScript(current)
	const after = detectScript(proposal)
	if (before !== undefined && after !== undefined && before !== after) return 'script'
	return editsWithin(current, proposal, Math.max(1, Math.floor(originalLength * limits.maxChangeRatio))) ? 'accepted' : 'rewrite'
}

export interface RepairOutcome {
	/** The segments to keep: every timestamp and speaker as it was, text replaced only where accepted. */
	segments: Segment[]
	/** One verdict per input segment, in order. */
	verdicts: RepairVerdict[]
	accepted: number
	/** Proposals refused by a check. `unchanged` and `missing` lines count as neither. */
	rejected: number
}

/** Judge a model's reply against the segments it was given, and keep only what passed. */
export function applyRepairs(segments: Segment[], output: string, limits: RepairLimits = DEFAULT_REPAIR_LIMITS): RepairOutcome {
	const lines = parseNumberedLines(output, segments.length)
	const verdicts: RepairVerdict[] = []
	const repaired: Segment[] = []
	let accepted = 0
	let rejected = 0
	for (const [index, segment] of segments.entries()) {
		const verdict = judgeRepair(segment.text, lines.get(index + 1), limits)
		verdicts.push(verdict)
		if (verdict === 'accepted') {
			accepted += 1
			repaired.push({ ...segment, text: lines.get(index + 1)!.trim() })
			continue
		}
		if (verdict !== 'unchanged' && verdict !== 'missing') rejected += 1
		repaired.push({ ...segment })
	}
	return { segments: repaired, verdicts, accepted, rejected }
}

/**
 * The lines a stored repair would actually change, paired with their originals.
 *
 * Here rather than in the dialog that renders it: what changed is a fact about the repair, and the
 * review screen is only one of the things that wants it.
 */
export function changedLines(segments: Segment[], repaired: Segment[]) {
	return segments
		.map((segment, index) => ({ index, start: segment.start, before: segment.text, after: repaired[index]?.text ?? segment.text }))
		.filter((line) => line.before !== line.after)
}

/** A one-line account of what a repair run did, for the report the user actually sees. */
export function repairTally(verdicts: RepairVerdict[]): Record<RepairVerdict, number> {
	const tally: Record<RepairVerdict, number> = { accepted: 0, unchanged: 0, missing: 0, empty: 0, length: 0, rewrite: 0, script: 0 }
	for (const verdict of verdicts) tally[verdict] += 1
	return tally
}
