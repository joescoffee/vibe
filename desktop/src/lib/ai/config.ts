/** The pre-3.2 shape of `summarize.llm`, kept only for migration. */
export interface LegacyLlmConfig {
	platform?: string
	enabled?: boolean
	model?: string
	prompt?: string
	contextTokens?: number
	maxTokens?: number
	claudeApiKey?: string
	ollamaBaseUrl?: string
	openaiBaseUrl?: string
	openaiApiKey?: string
}

/**
 * AI in Vibe: one connection, separate tasks.
 *
 * The connection is where the model lives. A task is one thing Vibe asks it to do, with
 * its own switch and its own prompt, so tuning the summary never changes what dictation
 * does to a sentence. Prompts belong to tasks, so changing the platform keeps them.
 */

export type AiPlatform = 'ollama' | 'claude' | 'openai'

export interface AiConnection {
	platform: AiPlatform
	model: string
	contextTokens: number
	claudeApiKey: string
	ollamaBaseUrl: string
	openaiBaseUrl: string
	openaiApiKey: string
}

export interface AiTask {
	enabled: boolean
	/** A preset id from `presets`, or `custom` once the prompt was edited. */
	preset: string
	prompt: string
	/**
	 * Fields this task overrides on the shared connection, when it does not run where the others do.
	 *
	 * An override, not a second connection: everything left out still comes from `connection`, so a
	 * task pinned to Ollama follows the same `ollamaBaseUrl` and the same context size the user set
	 * once. Absent means "run where everything else runs", which stays the answer for every task
	 * but repair.
	 *
	 * Repair needs it because it is the only task that sends the whole transcript -- the cost scales
	 * with recording length rather than with how much the user asked for -- and because its output
	 * is judged line by line anyway. A weaker local model proposes worse repairs and more of them
	 * are refused, which costs quality and never fidelity, so this is the one task where trading the
	 * strong paid model for a free local one has a bounded downside.
	 */
	connection?: Partial<AiConnection>
}

export interface AiSettings {
	connection: AiConnection
	tasks: {
		summary: AiTask & { autoOnFinish: boolean }
		dictation: AiTask
		repair: AiTask
	}
}

export const PLACEHOLDERS = {
	transcript: '{transcript}',
	text: '{text}',
	language: '{language}',
	speakers: '{speakers}',
} as const

const RULE = 'Output only the requested content. No introductions, explanations, or commentary.'

export interface Preset {
	id: string
	task: 'summary' | 'dictation' | 'repair'
	prompt: string
}

/** Starting points. Picking one fills the prompt; editing the prompt makes it "custom". */
export const presets: Preset[] = [
	{
		id: 'summary',
		task: 'summary',
		prompt: `${RULE}\n\nWrite a concise summary of this transcript in {language} using markdown. Include:\n- A short overview paragraph\n- 3-5 key takeaways as bullet points\n- Action items as a checklist if there are any\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'meeting-notes',
		task: 'summary',
		prompt: `${RULE}\n\nTurn this transcript into structured meeting notes in {language} using markdown. Include:\n- **Topics discussed** as headings\n- Key points under each topic\n- **Decisions** highlighted in bold\n- **Action items** as a checklist at the end\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'tldr',
		task: 'summary',
		prompt: `${RULE}\n\nWrite a TL;DR of this transcript in {language} using markdown. Start with a one-paragraph overview, then list the 3-5 most important takeaways as bold bullet points.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'translate',
		task: 'summary',
		prompt: `${RULE}\n\nTranslate this transcript into {language} (the current app language). Preserve the original structure and formatting. Use markdown headings and paragraphs. Do not wrap the output in fenced code blocks.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'article',
		task: 'summary',
		prompt: `${RULE}\n\nRewrite this transcript as a clean, well-structured article in {language}. Use markdown headings and paragraphs.\n\n"""\n{transcript}\n"""`,
	},
	{
		id: 'punctuation',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Fix punctuation, capitalization and obvious speech-to-text mistakes. Keep every word and the original language; do not add, remove, translate, summarize or rephrase anything. Return the corrected text only.\n\n"""\n{text}\n"""`,
	},
	{
		id: 'formal',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Rewrite it as polished, formal prose in the same language, keeping the meaning and every fact. Return the text only.\n\n"""\n{text}\n"""`,
	},
	{
		id: 'casual',
		task: 'dictation',
		prompt: `${RULE}\n\nThis is dictated speech. Make it read like a relaxed chat message in the same language, keeping the meaning. Return the text only.\n\n"""\n{text}\n"""`,
	},
	// The repair prompt is the only one whose shape the code depends on: `transcript-repair.ts`
	// reads the reply back by line number and refuses anything it cannot match, so a prompt that
	// stops asking for numbered lines does not produce a worse repair -- it produces no repair at
	// all. An edited prompt that drops the numbering is the one way to turn this task off by
	// accident, which is why the line protocol is stated twice here.
	{
		id: 'terms',
		task: 'repair',
		prompt: `${RULE}\n\nThese are the lines of a speech-recognition transcript, numbered. Fix only clear recognition errors: a term, name or word the recognizer heard as a similar-sounding one. Keep everything else exactly as it is -- the same language, the same Chinese script (never convert Traditional to Simplified or back), the same wording, the same punctuation. Do not translate, summarize, rephrase, merge, split, add or remove anything.\n\nReturn every line, each starting with its own number exactly as given, and nothing else. Same count, same order.\n\n"""\n{transcript}\n"""`,
	},
]

export function presetPrompt(id: string) {
	return presets.find((preset) => preset.id === id)?.prompt ?? ''
}

export const DEFAULT_AI: AiSettings = {
	connection: {
		platform: 'claude',
		model: defaultModel('claude'),
		contextTokens: 65_536,
		claudeApiKey: '',
		ollamaBaseUrl: 'http://localhost:11434',
		openaiBaseUrl: 'https://api.openai.com/v1',
		openaiApiKey: '',
	},
	tasks: {
		summary: { enabled: false, autoOnFinish: false, preset: 'summary', prompt: presetPrompt('summary') },
		dictation: { enabled: false, preset: 'punctuation', prompt: presetPrompt('punctuation') },
		// Off, and with no `autoOnFinish` to turn on. This is the one task that sends the whole
		// transcript rather than a sample or a summary of it, so it is also the one whose cost
		// scales with recording length -- a five-hour meeting is several requests of nothing but
		// transcript. It stays something a user asks for, one transcript at a time.
		// Pinned to Ollama, so turning it on does not quietly start sending whole transcripts to a
		// paid API because that is where summaries happen to run. The user can point it anywhere,
		// including back at the shared connection; this is the default, not a restriction.
		repair: { enabled: false, preset: 'terms', prompt: presetPrompt('terms'), connection: { platform: 'ollama', model: defaultModel('ollama') } },
	},
}

/**
 * The connection one task actually runs on: the shared one, with that task's overrides applied.
 *
 * Returns the shared object itself when a task overrides nothing, because `useSummaries` and
 * `useTermRepair` build their client from this with a `useMemo` keyed on it -- a fresh object every
 * render is a fresh client every render.
 */
export function connectionFor(settings: AiSettings, task: keyof AiSettings['tasks']): AiConnection {
	const override = settings.tasks[task]?.connection
	if (!override || Object.keys(override).length === 0) return settings.connection
	return { ...settings.connection, ...override }
}

function isTask(value: unknown): value is AiTask {
	return typeof value === 'object' && value !== null && typeof (value as AiTask).enabled === 'boolean' && typeof (value as AiTask).prompt === 'string'
}

/**
 * Fill in tasks a config written by an older version of Vibe does not have.
 *
 * The store returns a stored value whole, not merged over the default, so the moment a task is
 * added here every existing installation reads `tasks.<new>` as undefined -- and the type says it
 * cannot be, because the stored JSON is cast rather than parsed. The first render that touches
 * `tasks.repair.enabled` on a 3.2-era config is a TypeError, and no type check anywhere sees it.
 *
 * Returns `settings` itself when nothing is missing. That identity matters: a fresh object every
 * render is a fresh `connection` every render, and `useSummaries` builds its client from it.
 */
export function withTaskDefaults(settings: AiSettings): AiSettings {
	const summary = settings?.tasks?.summary
	const dictation = settings?.tasks?.dictation
	const repair = settings?.tasks?.repair
	if (settings?.connection && isTask(summary) && isTask(dictation) && isTask(repair) && repair.connection !== undefined) return settings
	return {
		connection: settings?.connection ?? { ...DEFAULT_AI.connection },
		tasks: {
			summary: { ...DEFAULT_AI.tasks.summary, ...(isTask(summary) ? summary : {}) },
			dictation: isTask(dictation) ? dictation : { ...DEFAULT_AI.tasks.dictation },
			// An absent override is "never set", not "deliberately shared" -- the two have to be
			// distinguishable, or a user who chose the shared connection on purpose gets pinned back
			// to Ollama on every launch. So absent is backfilled with the default and an explicit
			// `{}` means shared; the settings row writes `{}` rather than deleting the field.
			// Without this, a config written by the build that added the repair task but not this
			// override would keep running the whole transcript through the shared paid connection.
			repair: isTask(repair)
				? { ...repair, connection: repair.connection ?? { ...DEFAULT_AI.tasks.repair.connection } }
				: { ...DEFAULT_AI.tasks.repair, connection: { ...DEFAULT_AI.tasks.repair.connection } },
		},
	}
}

/** The default model for a platform, so switching platforms never leaves a Claude model on Ollama. */
export function defaultModel(platform: AiPlatform) {
	return platform === 'ollama' ? 'gemma4:e2b' : platform === 'openai' ? 'gpt-5.6-luna' : 'claude-sonnet-5'
}

/** Old `%s` prompts become `{transcript}` or `{text}`; anything else is left alone. */
export function modernizePrompt(prompt: string, task: 'summary' | 'dictation') {
	return prompt.replace(/%s/g, task === 'summary' ? PLACEHOLDERS.transcript : PLACEHOLDERS.text)
}

/**
 * The single `summarize.llm` object that served both summaries and dictation becomes a
 * connection plus two tasks. Its prompt was written for summaries, so it goes there;
 * dictation gets the punctuation preset, on only if the old switch was on, since that
 * switch used to run the summary prompt over dictated text.
 */
export function migrateLegacy(legacy: LegacyLlmConfig | null | undefined, autoSummarizeOnFinish = false): AiSettings {
	if (!legacy || typeof legacy !== 'object') return DEFAULT_AI
	const platform: AiPlatform = legacy.platform === 'ollama' || legacy.platform === 'openai' ? legacy.platform : 'claude'
	const prompt = legacy.prompt?.trim() ? modernizePrompt(legacy.prompt, 'summary') : presetPrompt('summary')
	const isDefault = presets.some((preset) => preset.task === 'summary' && preset.prompt === prompt)
	return {
		connection: {
			platform,
			model: legacy.model || defaultModel(platform),
			contextTokens: legacy.contextTokens ?? DEFAULT_AI.connection.contextTokens,
			claudeApiKey: legacy.claudeApiKey ?? '',
			ollamaBaseUrl: legacy.ollamaBaseUrl || DEFAULT_AI.connection.ollamaBaseUrl,
			openaiBaseUrl: legacy.openaiBaseUrl || DEFAULT_AI.connection.openaiBaseUrl,
			openaiApiKey: legacy.openaiApiKey ?? '',
		},
		tasks: {
			summary: {
				enabled: Boolean(legacy.enabled),
				autoOnFinish: Boolean(legacy.enabled && autoSummarizeOnFinish),
				preset: isDefault ? 'summary' : 'custom',
				prompt,
			},
			dictation: { ...DEFAULT_AI.tasks.dictation, enabled: Boolean(legacy.enabled) },
			// Not inherited from the old switch: that switch meant "summarize", and turning on a task
			// that rewrites the transcript because a user once enabled summaries would be a setting
			// they never chose.
			repair: { ...DEFAULT_AI.tasks.repair, connection: { ...DEFAULT_AI.tasks.repair.connection } },
		},
	}
}
