import { describe, expect, it } from 'vitest'
import { isNewerVersion, nameFromUrl, parseMediaLinks } from './ytdlp'

describe('isNewerVersion', () => {
	it('compares calendar versions by number, not as strings', () => {
		expect(isNewerVersion('2026.08.19', '2026.02.04')).toBe(true)
		expect(isNewerVersion('2026.02.04', '2026.08.19')).toBe(false)
		// The string compare this replaces got these two backwards.
		expect(isNewerVersion('2026.10.01', '2026.09.30')).toBe(true)
		expect(isNewerVersion('2026.09.30', '2026.10.01')).toBe(false)
	})

	it('treats the same version as not newer, which is what stops the nagging', () => {
		expect(isNewerVersion('2026.08.19', '2026.08.19')).toBe(false)
	})

	it('handles the same-day suffix yt-dlp occasionally publishes', () => {
		expect(isNewerVersion('2026.08.19.1', '2026.08.19')).toBe(true)
		expect(isNewerVersion('2026.08.19', '2026.08.19.1')).toBe(false)
	})

	it('offers an update when nothing is installed or the stored version is junk', () => {
		expect(isNewerVersion('2026.08.19', null)).toBe(true)
		expect(isNewerVersion('2026.08.19', undefined)).toBe(true)
		expect(isNewerVersion('2026.08.19', 'nightly')).toBe(true)
	})

	it('never prompts on a candidate it cannot parse', () => {
		expect(isNewerVersion('nightly', '2026.08.19')).toBe(false)
		expect(isNewerVersion('', '2026.08.19')).toBe(false)
	})
})

describe('parseMediaLinks', () => {
	it('takes one link per line, or several on a line, without repeats', () => {
		expect(parseMediaLinks('https://a.example/1\nhttps://a.example/2\r\n\n  https://a.example/1 https://a.example/3  ')).toEqual([
			'https://a.example/1',
			'https://a.example/2',
			'https://a.example/3',
		])
		expect(parseMediaLinks('   ')).toEqual([])
	})
})

describe('nameFromUrl', () => {
	it('names a video after its id, not after the word "watch"', () => {
		// The real case: the path segment is `watch` for every YouTube link ever pasted, so naming
		// by path would give every download the same name.
		expect(nameFromUrl('https://www.youtube.com/watch?v=DDNUCeSN24')).toBe('youtube-DDNUCeSN24')
	})

	it('falls back to the last path segment, without its extension', () => {
		expect(nameFromUrl('https://example.com/talks/buffett-2026.mp3')).toBe('example-buffett-2026')
	})

	it('uses the host alone when the path says nothing', () => {
		expect(nameFromUrl('https://podcast.fm/')).toBe('podcast')
	})

	it('keeps non-Latin titles rather than erasing them', () => {
		// A Chinese or Hebrew slug is a better name than a sanitised row of dashes, and this app's
		// users paste both.
		expect(nameFromUrl('https://example.com/講座/護城河')).toBe('example-護城河')
	})

	it('survives a paste that is not a URL', () => {
		// `new URL` throws, and this runs on the way to a download that should still happen.
		expect(nameFromUrl('not a url at all')).toBe('audio')
		expect(nameFromUrl('')).toBe('audio')
	})

	it('produces nothing a file system will reject', () => {
		const name = nameFromUrl('https://example.com/a%20b?v=../../etc/passwd')
		expect(name).not.toContain('/')
		expect(name).not.toContain('..')
		expect(name.length).toBeLessThanOrEqual(60)
	})
})
