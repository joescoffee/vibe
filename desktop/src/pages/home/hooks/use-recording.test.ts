// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'
import { formatConvertProgress, nextConvertProgress } from './use-recording'

describe('conversion progress folding', () => {
	it('takes the first payload as-is', () => {
		expect(nextConvertProgress(null, 37)).toBe(37)
	})

	it('rounds up so a conversion that has started never shows 0%', () => {
		expect(nextConvertProgress(null, 0.2)).toBe(1)
	})

	it('still reports 0 before any audio is written', () => {
		expect(nextConvertProgress(null, 0)).toBe(0)
	})

	it('never goes backwards', () => {
		expect(nextConvertProgress(80, 42)).toBe(80)
	})

	it('clamps a clock that overruns the probed duration', () => {
		// ffmpeg's final progress block can report a hair past the duration ffmpeg itself
		// printed in the header, which would otherwise render as 101%.
		expect(nextConvertProgress(99, 100.4)).toBe(100)
	})

	it('clamps a negative payload instead of trusting it', () => {
		expect(nextConvertProgress(null, -5)).toBe(0)
	})

	it('holds the last good value when a payload is not a number', () => {
		expect(nextConvertProgress(64, Number.NaN)).toBe(64)
		expect(nextConvertProgress(64, Number.POSITIVE_INFINITY)).toBe(64)
		expect(nextConvertProgress(null, Number.NaN)).toBe(0)
	})
})

describe('conversion progress label', () => {
	it('shows a percentage once one is known', () => {
		expect(formatConvertProgress(0)).toBe('0%')
		expect(formatConvertProgress(100)).toBe('100%')
	})

	it('distinguishes an unknown duration from zero progress', () => {
		// The whole point of the null branch: "—" says the length could not be read, while
		// "0%" would claim the conversion is measured and stuck.
		expect(formatConvertProgress(null)).toBe('—')
		expect(formatConvertProgress(null)).not.toBe('0%')
	})
})
