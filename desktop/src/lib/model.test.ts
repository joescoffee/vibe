import { describe, expect, it } from 'vitest'
import { withoutUnsupportedOptions, type ModelCapabilities } from './model'

const whisper: ModelCapabilities = {
	engine: 'whisper',
	requires_vad: false,
	languages: ['en'],
	language_detection: true,
	streaming: true,
	translation: true,
	timestamps: true,
	text_prompts: true,
}

const options = { lang: 'en', init_prompt: 'Punctuate. Use full sentences.', translate: true, n_threads: 4 }

describe('withoutUnsupportedOptions', () => {
	it('sends everything to a model that takes prompts and translation', () => {
		expect(withoutUnsupportedOptions(options, whisper)).toEqual(options)
	})

	it('drops the prompt and translation for engines that reject them, keeping the rest', () => {
		expect(withoutUnsupportedOptions(options, { ...whisper, engine: 'parakeet', text_prompts: false, translation: false })).toEqual({
			lang: 'en',
			n_threads: 4,
		})
	})

	it('leaves the options alone when no capabilities are known yet', () => {
		expect(withoutUnsupportedOptions(options, null)).toEqual(options)
		expect(withoutUnsupportedOptions(options, undefined)).toBe(options)
	})

	it('reports no seed for a model that cannot take one, which is what a record must store', () => {
		// `use-transcribe-queue`'s `persist` saves `initPrompt` through this function rather than
		// straight from settings. For Chinese the seed is the only lever over script, so a record
		// naming a seed that was stripped before the run would explain the output wrongly -- worse
		// than explaining nothing. Named for that consumer, because the general case above does
		// not say which caller depends on `init_prompt` in particular being absent.
		const seeded = { ...options, init_prompt: '以下是繁體中文的逐字稿。' }
		expect(withoutUnsupportedOptions(seeded, { ...whisper, engine: 'parakeet', text_prompts: false }).init_prompt).toBeUndefined()
		expect(withoutUnsupportedOptions(seeded, whisper).init_prompt).toBe('以下是繁體中文的逐字稿。')
	})
})
