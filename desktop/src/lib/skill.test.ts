import { describe, expect, it } from 'vitest'
import { CONFIG_KEYS } from './config-keys'
import { composeSkill, withFrontmatter, type SkillContext } from './skill'

const context: SkillContext = {
	baseUrl: 'http://127.0.0.1:51234',
	serverSkill: '# Server Local Transcription API\n\nBase URL: http://127.0.0.1:51234\n',
	transcriptsFolder: '/Users/me/Documents/Vibe',
	configPath: '/Users/me/Library/Application Support/vibe/app_config.json',
	dictationShortcut: 'Alt+Space',
	serverBinary: '/Applications/vibe.app/Contents/MacOS/server',
	vibeBinary: '/Applications/vibe.app/Contents/MacOS/vibe',
}

describe('composeSkill', () => {
	// A refactor that drops a section is invisible until an agent is missing half its instructions.
	it('keeps every part an agent needs', () => {
		const skill = composeSkill(context)
		expect(skill).toContain('# Server Local Transcription API')
		expect(skill).toContain(context.baseUrl)
		expect(skill).toContain(context.transcriptsFolder!)
		expect(skill).toContain(context.configPath!)
		expect(skill).toContain('transcript.vibe.json')
		expect(skill).toContain('"dictation.shortcut": "Alt+Space"')
		expect(skill).toContain('# When invoked without a task')
	})

	// The port is per-run: an agent that cannot find the live one, or the offline route, is stuck.
	it('routes around the dynamic port', () => {
		const skill = composeSkill(context)
		expect(skill).toContain(CONFIG_KEYS.apiBaseUrl)
		expect(skill).toContain('/health')
		expect(skill).toContain(context.serverBinary!)
		expect(skill).toContain(context.vibeBinary!)
	})

	/**
	 * A field the record carries and the skill never mentions is a field no agent reads. That is
	 * not hypothetical here: `sourceUrl` and `initPrompt` were both stored for a release before
	 * anything told an agent they existed, and the units of `start`/`stop` were documented as
	 * milliseconds while the code wrote centiseconds -- a silent factor of ten in every citation.
	 * This list is the one place to update when `TranscriptRecord` grows a field.
	 */
	it('names every field of the record an agent can read', () => {
		const skill = composeSkill(context)
		for (const field of [
			'sourcePath',
			'sourceUrl',
			'createdAt',
			'language',
			'modelPath',
			'initPrompt',
			'audioFile',
			'segments',
			'speakerNames',
			'summary',
			'thread',
			'repairedSegments',
		]) {
			// As a JSON key or in backticks, not merely somewhere in the prose. A bare `toContain`
			// here passes `segments` on the strength of `repairedSegments` and `summary` on an
			// ordinary English sentence, which would make this test agree with a document that
			// documents nothing.
			expect(skill, field).toMatch(new RegExp(`("${field}"|\`${field}\`)`))
		}
		expect(skill).toContain('centiseconds')
	})

	it('tells an agent a repair is a proposal, not the transcript', () => {
		expect(composeSkill(context)).toMatch(/repairedSegments[\s\S]{0,400}proposal/)
	})

	it('still names both transcript layouts when the folder cannot be resolved', () => {
		const skill = composeSkill({ ...context, transcriptsFolder: null, configPath: null, serverBinary: null, vibeBinary: null })
		expect(skill).toContain('$HOME/Documents/Vibe')
		expect(skill).toContain('Settings → API & Agents → Config file')
		expect(skill).toContain('bundles the `server` engine')
	})
})

describe('withFrontmatter', () => {
	it('opens with the frontmatter the agent runtimes index by', () => {
		expect(withFrontmatter(composeSkill(context)).split('\n').slice(0, 4)).toEqual(['---', 'name: vibe', expect.stringContaining('description:'), '---'])
	})
})
