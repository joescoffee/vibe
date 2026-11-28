import { platform, arch } from '@tauri-apps/plugin-os'
import { invoke } from '@tauri-apps/api/core'
import * as fs from '@tauri-apps/plugin-fs'
import * as path from '@tauri-apps/api/path'
import { ytDlpAssetNames, ytDlpDownloadUrl } from './config'

// Resolved on demand rather than at import time: `platform()` reads `window`, so touching
// it at module scope makes this file unimportable outside a webview (tests included).
function getPlatformArch() {
	return `${platform()}-${arch()}`
}

async function getBinaryPath() {
	const localDataPath = await path.appLocalDataDir()
	return await path.join(localDataPath, ytDlpAssetNames[getPlatformArch()])
}

export async function exists() {
	const binaryPath = await getBinaryPath()
	return await fs.exists(binaryPath)
}

/**
 * yt-dlp tags are calendar versions — `2026.08.19`, occasionally with a same-day suffix like
 * `2026.08.19.1`. Comparing them as plain strings makes every differing tag look like an update,
 * which is what turned the update prompt into a nag, so compare the numbers segment by segment.
 * An unknown (missing or unparsable) current version counts as older, so an update is offered.
 */
export function isNewerVersion(candidate: string, current: string | null | undefined): boolean {
	const parse = (version: string) => version.split('.').map((part) => Number.parseInt(part, 10))
	const candidateParts = parse(candidate)
	if (candidateParts.some(Number.isNaN)) return false
	if (!current) return true
	const currentParts = parse(current)
	if (currentParts.some(Number.isNaN)) return true
	for (let index = 0; index < Math.max(candidateParts.length, currentParts.length); index += 1) {
		const left = candidateParts[index] ?? 0
		const right = currentParts[index] ?? 0
		if (left !== right) return left > right
	}
	return false
}

export async function getLatestVersion(): Promise<string> {
	return await invoke<string>('get_latest_ytdlp_version')
}

export async function downloadYtDlp(version: string) {
	const url = ytDlpDownloadUrl(version, getPlatformArch())
	const binaryPath = await getBinaryPath()
	await invoke('download_file', { url, path: binaryPath })
}

export async function downloadAudio(url: string) {
	const outPath = await invoke<string>('get_temp_path', { ext: 'm4a' })
	await invoke<string>('download_audio', { url, outPath })
	return outPath
}

/**
 * A recognizable project name from the link itself.
 *
 * A URL job used to be named after the staging file yt-dlp wrote into -- a date and ten random
 * characters, as in `Url-2026-11-28 12-18-42-DDNUCeSN24` -- so a folder of downloads could not be
 * told apart without opening each one. The link is the only thing that distinguishes them.
 *
 * A query parameter beats the path, because the path often carries nothing: `youtube.com/watch?v=x`
 * has to be named after `x`, not after `watch`.
 */
/** Percent-decoded where it can be; a malformed escape keeps the raw text rather than throwing. */
function decodeSegment(value: string) {
	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
}

export function nameFromUrl(url: string): string {
	let host = ''
	let tail = ''
	try {
		const parsed = new URL(url.trim())
		// The first host label, so `www.youtube.com` and `youtube.com` name the same thing.
		host = parsed.hostname.replace(/^www\./i, '').split('.')[0] ?? ''
		const param = parsed.searchParams.get('v') ?? parsed.searchParams.get('id') ?? ''
		// `pathname` is percent-encoded, so a Chinese or Hebrew slug arrives as `%E8%AD%B7...` and
		// would sanitise down to a row of hex pairs. Decoding first is what keeps a non-Latin title
		// readable, and this app's users paste those routinely.
		const segment = decodeSegment(parsed.pathname.split('/').filter(Boolean).pop() ?? '')
		tail = param || segment.replace(/\.[a-z0-9]{1,5}$/i, '')
	} catch {
		// Not something the platform can parse. A paste that is not quite a URL still has to
		// produce a usable name rather than throw on the way to a download.
		return 'audio'
	}
	const safe = [host, tail]
		.filter(Boolean)
		.join('-')
		// No dots in the allowed set: `?v=../../etc/passwd` would otherwise survive as
		// `example-..-..-etc-passwd`. A project name has no use for them, and the media extension
		// is already stripped above.
		.replace(/[^\p{L}\p{N}_-]+/gu, '-')
		.replace(/-{2,}/g, '-')
		.replace(/^[-_]+|[-_]+$/g, '')
		.slice(0, 60)
	return safe || 'audio'
}

/** Every link in the box, one per line or several separated by spaces, without repeats. */
export function parseMediaLinks(input: string): string[] {
	return [...new Set(input.split(/\s+/).filter(Boolean))]
}
