import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CONFIG_KEYS } from './config-keys'

/**
 * `app_config.json` has two sets of writers that never see each other's source: this file, and the
 * Rust code under `src-tauri/`. Three Rust constants already carried a "Must match
 * `CONFIG_KEYS.x`" comment, and prose is all it was -- `models_folder` drifted anyway and lived as
 * two unlinked string literals, declared nowhere, so `verify-vibe`'s `config-set` refused the key
 * and `Change Models Folder` had no restore path.
 *
 * The two sides get the rule their language can carry. Rust may name a key however it likes as
 * long as the key itself is declared here; TypeScript, which has `CONFIG_KEYS` and an import path,
 * may not write the literal at all.
 *
 * These are ratchets, the shape `module-graph.test.ts` already uses here. The exemption lists are
 * not a claim that those keys are right; they are the record of what was there when the check went
 * in. A new undeclared key fails on the pull request that adds it, and removing an exemption is a
 * one-line edit -- which is the point, because either way the decision becomes explicit.
 */

const SRC = dirname(dirname(fileURLToPath(import.meta.url)))
const RUST_SRC = join(dirname(SRC), 'src-tauri', 'src')

/** Keys Rust owns outright: nothing under `desktop/src/` reads or writes them. */
const RUST_ONLY_KEYS: Record<string, string> = {
	'handoff.enabled': 'the user opts in through a Rust command; no TS code names the key',
	'handoff.pairing': 'paired-device credentials, hashed at rest and only ever handled in devices.rs',
	dictation_indicator_enabled: 'written by set_dictation_indicator_enabled, read by the indicator window',
	analytics_install_id: 'a generated id rather than a setting, so nothing should offer it for editing',
}

/**
 * A migration names keys that no longer exist -- that is what it is for -- so it is the one place a
 * literal belongs. This file is the other: it quotes the pattern it bans.
 */
const LITERALS_ALLOWED = ['lib/migrations/', 'lib/config-keys.test.ts']

function sourceFiles(root: string, suffixes: string[]): string[] {
	const found: string[] = []
	for (const entry of readdirSync(root)) {
		const full = join(root, entry)
		if (statSync(full).isDirectory()) found.push(...sourceFiles(full, suffixes))
		else if (suffixes.some((suffix) => entry.endsWith(suffix))) found.push(full)
	}
	return found
}

/**
 * Every config key Rust names, as a constant or inline at a store call.
 *
 * Both shapes, because the app contains both and a check that saw only constants would wave
 * through the inline literal -- which is the shape the key this test was written for had.
 * Commented-out lines are skipped: `logging.rs` holds a dead `store.get("prefs_log_to_file")`
 * inside a comment block, and counting it would make the check demand a key nothing reads.
 */
function rustConfigKeys(): { name: string; value: string; where: string }[] {
	const declaration = /(?:pub\s+)?const\s+([A-Z0-9_]+)\s*:\s*&(?:'static\s+)?str\s*=\s*"([^"]*)"\s*;/
	const inline = /\bstore\s*\.\s*(get|set|delete)\(\s*"([^"]*)"/
	const found: { name: string; value: string; where: string }[] = []
	for (const file of sourceFiles(RUST_SRC, ['.rs'])) {
		const where = relative(RUST_SRC, file)
		readFileSync(file, 'utf8')
			.split('\n')
			.forEach((line) => {
				if (line.trimStart().startsWith('//')) return
				const constant = declaration.exec(line)
				if (constant && (constant[1].startsWith('CONFIG_KEY') || constant[1].endsWith('_KEY'))) {
					found.push({ name: constant[1], value: constant[2], where })
					return
				}
				const literal = inline.exec(line)
				if (literal) found.push({ name: `store.${literal[1]}(..)`, value: literal[2], where })
			})
	}
	return found
}

/**
 * A literal key handed to a config accessor. The optional type argument is not decoration: the
 * first version of this pattern lacked it, so it walked past `store.get<boolean>('analytics_enabled')`
 * in two files -- both live violations -- and reported the frontend clean.
 */
const LITERAL_AT_ACCESSOR =
	/\b(?:store\s*\??\s*\.\s*(?:set|get|delete)|readConfig|writeConfig|deleteConfig|usePersisted)\s*(?:<[^<>()]*>)?\s*\(\s*(['"])([^'"]+)\1/

describe('config keys', () => {
	it('still finds the Rust keys it is meant to check', () => {
		// A pattern that stopped matching would report every key fine rather than every key
		// unknown, which is the failure that does not look like one.
		expect(rustConfigKeys().length).toBeGreaterThanOrEqual(10)
	})

	it('declares every config key Rust names', () => {
		const declared = new Set<string>(Object.values(CONFIG_KEYS))
		const undeclared = rustConfigKeys()
			.filter(({ value }) => !declared.has(value) && !(value in RUST_ONLY_KEYS))
			.map(({ name, value, where }) => `${where}: ${name} = ${JSON.stringify(value)}`)
		expect(undeclared).toEqual([])
	})

	it('holds no exemption for a key Rust no longer names', () => {
		const present = new Set(rustConfigKeys().map(({ value }) => value))
		expect(Object.keys(RUST_ONLY_KEYS).filter((key) => !present.has(key))).toEqual([])
	})

	it('drops an exemption once the key is declared here', () => {
		const declared = new Set<string>(Object.values(CONFIG_KEYS))
		expect(Object.keys(RUST_ONLY_KEYS).filter((key) => declared.has(key))).toEqual([])
	})

	it('passes no literal config key to an accessor outside config-keys.ts', () => {
		const offenders: string[] = []
		for (const file of sourceFiles(SRC, ['.ts', '.tsx'])) {
			const where = relative(SRC, file)
			if (where === join('lib', 'config-keys.ts')) continue
			if (LITERALS_ALLOWED.some((allowed) => where.startsWith(allowed))) continue
			readFileSync(file, 'utf8')
				.split('\n')
				.forEach((line, index) => {
					const match = LITERAL_AT_ACCESSOR.exec(line)
					if (match) offenders.push(`${where}:${index + 1}: ${match[2]}`)
				})
		}
		expect(offenders).toEqual([])
	})
})
