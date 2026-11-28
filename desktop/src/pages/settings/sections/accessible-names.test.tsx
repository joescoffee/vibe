// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { DEFAULT_AI } from '~/lib/ai'
import { DEFAULT_AUTO_EXPORT } from '~/lib/auto-export'
import { m } from '~/paraglide/messages.js'
import { DEFAULT_EXPORT_OPTIONS, DEFAULT_MODEL_OPTIONS, defaultOptions, type Preference } from '~/providers/preference'
import { AdvancedSection } from './advanced'
import { AiSection } from './ai'
import { AiPromptSection } from './ai-prompt'
import { ApiSection } from './api'
import { AudioProcessingSection } from './audio-processing'
import { AutoExportSection } from './auto-export'
import { DictationSection } from './dictation'
import { GeneralSection } from './general'
import { ModelsSection } from './models'
import { PhoneSection } from './phone'
import { PrivacySection } from './privacy'
import { RecordingSection } from './recording'
import type { SettingsViewModel } from './shared'
import { TranscriptionSection } from './transcription'
import { TuningSection } from './tuning'
import { WhisperOptionsSection } from './whisper-options'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	hotkey: {
		hotkeyEnabled: true,
		hotkeyActivationMode: 'push-to-talk' as const,
		hotkeyOutputMode: 'clipboard' as const,
		hotkeyShortcut: 'CmdOrCtrl+Shift+D',
		hotkeyNormalizeOutput: true,
		hotkeyShortcutError: null,
		hotkeyShortcutRegistered: true,
	},
	recordingShortcut: {
		recordingShortcutEnabled: false,
		recordingShortcut: 'CmdOrCtrl+Shift+R',
	},
	/** `usePreferenceProvider`'s answer. Filled from the stub below, which needs imports a hoisted block cannot have. */
	preference: {} as Preference,
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }))
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'macos' }))
vi.mock('@tauri-apps/plugin-autostart', () => ({ isEnabled: vi.fn(async () => false), enable: vi.fn(), disable: vi.fn() }))
// Three sections read a provider instead of the view model. Only the hooks are replaced, because
// the same modules also export the defaults the sections render from, and a stubbed default would
// describe a shape the sections no longer get.
vi.mock('~/providers/preference', async (importOriginal) => ({
	...(await importOriginal<typeof import('~/providers/preference')>()),
	usePreferenceProvider: () => mocks.preference,
}))
vi.mock('~/providers/hotkey', async (importOriginal) => ({
	...(await importOriginal<typeof import('~/providers/hotkey')>()),
	useHotkeyProvider: () => mocks.hotkey,
}))
vi.mock('~/providers/recording-shortcut', () => ({ useRecordingShortcut: () => mocks.recordingShortcut }))

/** What a section reads off the sidecar while it renders; everything else answers `undefined`. */
const sidecarReads: Record<string, unknown> = {
	handoff_status: { enabled: true, devices: [] },
	get_dictation_indicator_enabled: true,
	get_microphone_permission_status: 'granted',
	get_system_audio_permission_status: 'granted',
	get_screen_recording_permission_status: 'granted',
}

const noop = () => {}

/** Any non-whitespace accessible name, so a case asserts "named at all" without naming it. */
const named = /\S/

const vm = {
	preference: {
		analyticsEnabled: true,
		saveTranscripts: true,
		soundOnFinish: true,
		focusOnFinish: true,
		displayLanguage: 'en-US',
		theme: 'light',
		closeToTray: true,
		preventSleep: true,
		shouldCheckYtDlpVersion: true,
		unloadTimeoutMinutes: 0,
		cpuVariant: 'auto',
		diarizeEnabled: true,
		stableTimestampsEnabled: true,
		noGpu: false,
		modelPath: null,
		modelDisplayNames: {},
		modelMetadata: null,
		modelOptions: DEFAULT_MODEL_OPTIONS,
		ffmpegOptions: defaultOptions.ffmpegOptions,
		autoExport: DEFAULT_AUTO_EXPORT,
		exportOptions: DEFAULT_EXPORT_OPTIONS,
		recentLanguages: [],
		// A folder of its own keeps the projects listing off the documents directory, which no
		// mocked command answers for.
		projectsPath: '/projects',
		// The summary task is on because the auto-summarize row only exists while it is, and that
		// row holds one of the AI section's three switches.
		ai: { ...DEFAULT_AI, tasks: { ...DEFAULT_AI.tasks, summary: { ...DEFAULT_AI.tasks.summary, enabled: true } } },
		meetingDetectionEnabled: true,
		autoTranscribeAfterRecording: true,
	},
	models: [],
	corruptModels: [],
	gpuDevices: [],
	isMacOS: true,
	apiBaseUrl: null,
	isStartingApiServer: false,
	isStoppingApiServer: false,
	downloadURL: '',
	defaultProjectsPath: '/projects',
	aiTest: null,
	aiErrorCopied: false,
} as unknown as SettingsViewModel

Object.assign(mocks.preference, vm.preference)

async function show(section: ReactNode) {
	render(<TooltipProvider>{section}</TooltipProvider>)
	// Sections load their initial state on mount, so count switches once those answers have landed.
	await act(async () => {})
}

interface SectionCase {
	name: string
	render: () => Promise<void>
	/**
	 * How many switches the section renders under the stub above. Mandatory, because without it a
	 * stub that collapsed every conditional would satisfy "all of them are named" with nothing on
	 * screen.
	 */
	switches: number
}

const sections: SectionCase[] = [
	{ name: 'privacy', switches: 2, render: () => show(<PrivacySection vm={vm} />) },
	{ name: 'whisper-options', switches: 2, render: () => show(<WhisperOptionsSection vm={vm} />) },
	{ name: 'tuning', switches: 2, render: () => show(<TuningSection vm={vm} onOpenWhisper={noop} onOpenAudio={noop} />) },
	{ name: 'audio-processing', switches: 1, render: () => show(<AudioProcessingSection vm={vm} />) },
	// Five: the four it always had plus the tidy-text row, which the export dialog shows too.
	{ name: 'auto-export', switches: 5, render: () => show(<AutoExportSection vm={vm} />) },
	{ name: 'transcription', switches: 3, render: () => show(<TranscriptionSection vm={vm} onOpenAutoExport={noop} />) },
	{ name: 'general', switches: 3, render: () => show(<GeneralSection vm={vm} />) },
	// Two, not one. `devToolsEnabled` is `import.meta.env.DEV`, which vitest leaves on, so the
	// developer group and its fake-update switch render here as they do in a dev build.
	{ name: 'advanced', switches: 2, render: () => show(<AdvancedSection vm={vm} />) },
	// Four: the summary task and its auto-on-finish switch, dictation, and the repair task.
	{ name: 'ai', switches: 4, render: () => show(<AiSection vm={vm} onOpenPrompt={noop} />) },
	{ name: 'dictation', switches: 3, render: () => show(<DictationSection vm={vm} onOpenCleanup={noop} />) },
	{ name: 'api', switches: 1, render: () => show(<ApiSection vm={vm} />) },
	{ name: 'models', switches: 1, render: () => show(<ModelsSection vm={vm} />) },
	{ name: 'ai-prompt (summary)', switches: 1, render: () => show(<AiPromptSection vm={vm} task="summary" />) },
	{ name: 'ai-prompt (dictation)', switches: 1, render: () => show(<AiPromptSection vm={vm} task="dictation" />) },
	{ name: 'ai-prompt (repair)', switches: 1, render: () => show(<AiPromptSection vm={vm} task="repair" />) },
	{ name: 'recording', switches: 3, render: () => show(<RecordingSection />) },
	{ name: 'phone', switches: 1, render: () => show(<PhoneSection pairingOpen={false} onPairingChange={noop} />) },
]

beforeEach(() => {
	mocks.invoke.mockReset()
	mocks.invoke.mockImplementation(async (command: string) => sidecarReads[command])
})

afterEach(() => {
	cleanup()
	vi.restoreAllMocks()
})

describe('every switch a settings section renders has an accessible name', () => {
	// A row claiming no switches would pass its own case with nothing on screen, so the table is
	// checked once here rather than inside the cases, which assert only what rendered.
	it('expects at least one switch from every section in the table', () => {
		expect(sections.filter((section) => section.switches < 1).map((section) => section.name)).toEqual([])
	})

	for (const section of sections) {
		it(section.name, async () => {
			await section.render()
			expect(screen.getAllByRole('switch')).toHaveLength(section.switches)
			expect(screen.getAllByRole('switch', { name: named })).toHaveLength(section.switches)
		})
	}

	// The cases above would accept any name at all. The AX harness looks for the row's own visible
	// text, so one case pins a real switch to the catalog string a reader of the screen would use.
	it('gives a switch the row label a reader sees', async () => {
		await show(<GeneralSection vm={vm} />)
		expect(screen.getByRole('switch', { name: m.closeToTray() })).toBeTruthy()
	})
})
