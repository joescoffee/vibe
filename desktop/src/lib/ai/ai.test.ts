import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI, migrateLegacy, modernizePrompt, presetPrompt, withTaskDefaults, type AiSettings } from './config'
import { chunkLines, createClient, fillPrompt, inputBudgetBytes, testConnection } from './client'

const fetchMock = vi.fn()
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (...args: unknown[]) => fetchMock(...args) }))

afterEach(() => fetchMock.mockReset())

describe('migrateLegacy', () => {
	it('returns the defaults with nothing to migrate', () => {
		expect(migrateLegacy(null)).toEqual(DEFAULT_AI)
		expect(migrateLegacy(undefined)).toEqual(DEFAULT_AI)
	})

	it('moves the old prompt to the summary task and gives dictation its own', () => {
		const migrated = migrateLegacy(
			{ platform: 'ollama', enabled: true, model: 'llama3', prompt: 'Summarize: %s', ollamaBaseUrl: 'http://box:11434', contextTokens: 8192 } as never,
			true,
		)
		expect(migrated.connection).toMatchObject({ platform: 'ollama', model: 'llama3', ollamaBaseUrl: 'http://box:11434', contextTokens: 8192 })
		expect(migrated.tasks.summary).toEqual({ enabled: true, autoOnFinish: true, preset: 'custom', prompt: 'Summarize: {transcript}' })
		expect(migrated.tasks.dictation).toEqual({ enabled: true, preset: 'punctuation', prompt: presetPrompt('punctuation') })
	})

	it('keeps the summary off when it was off', () => {
		const migrated = migrateLegacy({ platform: 'claude', enabled: false, prompt: '' } as never, true)
		expect(migrated.tasks.summary.enabled).toBe(false)
		expect(migrated.tasks.summary.autoOnFinish).toBe(false)
		expect(migrated.tasks.summary.preset).toBe('summary')
	})

	it('modernizes only the placeholder', () => {
		expect(modernizePrompt('a %s b', 'dictation')).toBe('a {text} b')
	})
})

describe('fillPrompt', () => {
	it('fills every placeholder, and %s for old prompts', () => {
		expect(fillPrompt('{language}: {transcript} / {speakers}', { transcript: 'hi', language: 'Hebrew', speakers: 'A, B' })).toBe('Hebrew: hi / A, B')
		expect(fillPrompt('old %s', { text: 'hi' })).toBe('old hi')
		expect(fillPrompt('{text}', { transcript: 'hi' })).toBe('hi')
	})
})

describe('chunkLines', () => {
	it('keeps one chunk when it fits, splits between lines when it does not', () => {
		const lines = ['one', 'two', 'three']
		expect(chunkLines(lines, '{transcript}', 4096)).toEqual(['one\ntwo\nthree'])
		const long = Array.from({ length: 200 }, (_, index) => `line ${index} ${'x'.repeat(100)}`)
		const chunks = chunkLines(long, '{transcript}', 4096)
		expect(chunks.length).toBeGreaterThan(1)
		expect(chunks.join('\n')).toBe(long.join('\n'))
		const budget = inputBudgetBytes(4096)
		for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(budget)
	})
})

function streamResponse(lines: string[]) {
	const encoder = new TextEncoder()
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const line of lines) controller.enqueue(encoder.encode(line + '\n'))
			controller.close()
		},
	})
	return { ok: true, status: 200, statusText: 'OK', body, text: async () => lines.join('\n'), json: async () => ({}) }
}

describe('createClient', () => {
	it('streams Ollama NDJSON', async () => {
		fetchMock.mockResolvedValue(streamResponse(['{"response":"Hel"}', '{"response":"lo"}', '{"done":true}']))
		const tokens: string[] = []
		const text = await createClient({ ...DEFAULT_AI.connection, platform: 'ollama' }).stream('p', (token) => tokens.push(token))
		expect(text).toBe('Hello')
		expect(tokens).toEqual(['Hel', 'lo'])
		expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:11434/api/generate')
		expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ stream: true, model: DEFAULT_AI.connection.model })
	})

	it('streams OpenAI SSE and stops at [DONE]', async () => {
		fetchMock.mockResolvedValue(
			streamResponse(['data: {"choices":[{"delta":{"content":"a"}}]}', '', 'data: {"choices":[{"delta":{"content":"b"}}]}', 'data: [DONE]']),
		)
		const text = await createClient({ ...DEFAULT_AI.connection, platform: 'openai', openaiApiKey: 'k' }).stream('p', () => {})
		expect(text).toBe('ab')
		expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer k')
	})

	it('streams Claude content deltas only', async () => {
		fetchMock.mockResolvedValue(
			streamResponse([
				'event: message_start',
				'data: {"type":"message_start"}',
				'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}',
			]),
		)
		const text = await createClient({ ...DEFAULT_AI.connection, platform: 'claude' }).stream('p', () => {})
		expect(text).toBe('hi')
	})

	it('turns an error body into a readable message', async () => {
		fetchMock.mockResolvedValue({ ok: false, status: 401, statusText: 'Unauthorized', text: async () => '{"error":{"message":"bad key"}}' })
		const result = await testConnection({ ...DEFAULT_AI.connection, platform: 'openai' })
		expect(result).toMatchObject({ ok: false, error: 'OpenAI: 401 Unauthorized · bad key' })
	})

	it('reports a working connection with its latency', async () => {
		fetchMock.mockResolvedValue({ ok: true, json: async () => ({ content: [{ text: 'OK' }] }) })
		const result = await testConnection(DEFAULT_AI.connection)
		expect(result).toMatchObject({ ok: true, reply: 'OK' })
	})
})

describe('withTaskDefaults', () => {
	// The store hands back the object it stored, not the default merged with it, so every task
	// added after a release is undefined on every installation that predates it -- and the type
	// says it cannot be, because the stored JSON is cast rather than parsed. These are the shapes
	// a real config file has, not hypotheticals.
	it('fills a task a 3.2-era config never heard of', () => {
		const stored = {
			connection: DEFAULT_AI.connection,
			tasks: { summary: DEFAULT_AI.tasks.summary, dictation: DEFAULT_AI.tasks.dictation },
		} as unknown as AiSettings

		const settings = withTaskDefaults(stored)

		expect(settings.tasks.repair).toEqual(DEFAULT_AI.tasks.repair)
		expect(settings.tasks.repair.enabled).toBe(false)
	})

	it('keeps an edited prompt and an enabled switch exactly as stored', () => {
		const stored = {
			connection: { ...DEFAULT_AI.connection, platform: 'ollama' },
			tasks: {
				summary: { ...DEFAULT_AI.tasks.summary, enabled: true, preset: 'custom', prompt: 'mine {transcript}' },
				dictation: DEFAULT_AI.tasks.dictation,
			},
		} as unknown as AiSettings

		const settings = withTaskDefaults(stored)

		expect(settings.connection.platform).toBe('ollama')
		expect(settings.tasks.summary).toMatchObject({ enabled: true, preset: 'custom', prompt: 'mine {transcript}' })
		expect(settings.tasks.summary.autoOnFinish).toBe(false)
	})

	it('returns the same object when nothing is missing, because a new one every render is a new connection every render', () => {
		expect(withTaskDefaults(DEFAULT_AI)).toBe(DEFAULT_AI)
	})

	it('replaces a task stored as something that is not a task', () => {
		const stored = { connection: DEFAULT_AI.connection, tasks: { ...DEFAULT_AI.tasks, repair: 'yes' } } as unknown as AiSettings

		expect(withTaskDefaults(stored).tasks.repair).toEqual(DEFAULT_AI.tasks.repair)
	})

	it('survives a config with no tasks at all', () => {
		expect(withTaskDefaults({ connection: DEFAULT_AI.connection } as unknown as AiSettings).tasks).toEqual(DEFAULT_AI.tasks)
	})
})

describe('the repair preset', () => {
	it('asks for the transcript, because the code fills that placeholder and no other', () => {
		expect(presetPrompt('terms')).toContain('{transcript}')
	})

	it('asks for the numbering the reply is read back by', () => {
		// Not decoration: `applyRepairs` matches lines by number and refuses what it cannot match,
		// so a prompt that stops asking for numbers produces no repair rather than a worse one.
		expect(presetPrompt('terms')).toMatch(/number/i)
	})

	it('is off by default, and has no auto-run switch to turn on', () => {
		expect(DEFAULT_AI.tasks.repair.enabled).toBe(false)
		expect(DEFAULT_AI.tasks.repair).not.toHaveProperty('autoOnFinish')
	})

	it('is not inherited from the pre-3.2 summarize switch', () => {
		expect(migrateLegacy({ enabled: true, prompt: 'summarize %s' }).tasks.repair.enabled).toBe(false)
	})
})
