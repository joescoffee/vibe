import { invoke } from '@tauri-apps/api/core'
import { dirname, downloadDir, join } from '@tauri-apps/api/path'
import * as clipboard from '@tauri-apps/plugin-clipboard-manager'
import * as dialog from '@tauri-apps/plugin-dialog'
import * as fs from '@tauri-apps/plugin-fs'
import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { formatExtensions, type TextFormat } from '~/components/format-select'
import { openPath } from '~/lib/app'
import { toDocx } from '~/lib/docx'
import { projectExportFilename } from '~/lib/project-name'
import { transcriptToPdf } from '~/lib/pdf/transcript-pdf'
import { serializeTranscriptExport, type TranscriptExportContent, type TranscriptExportOptions, type TranscriptProvenance } from '~/lib/transcript-export'
import type { Segment, SpeakerNames } from '~/lib/transcript'
import type { NamedPath } from '~/lib/types'
import { usePreferenceProvider } from '~/providers/preference'

interface UseTranscriptExportOptions {
	enabled?: boolean
	/** Overrides the app's text direction for this export only. */
	direction?: 'rtl' | 'ltr'
	segments: Segment[]
	summary?: string
	file: NamedPath | null
	format: TextFormat
	content: TranscriptExportContent
	showTimestamps: boolean
	showSpeakers: boolean
	speakerNames?: SpeakerNames
	/** Source, language and model. No `createdAt`: an interactive export can happen days after the
	 * transcription, and stamping export time as the transcription date would be a false fact. */
	provenance?: TranscriptProvenance
	/** Deterministic cleaning of the prose formats, as the dialog has it set. */
	tidy?: boolean
}

export function useTranscriptExport({
	enabled = true,
	direction,
	segments,
	summary,
	file,
	format,
	content,
	showTimestamps,
	showSpeakers,
	speakerNames,
	provenance,
	tidy,
}: UseTranscriptExportOptions) {
	const preference = usePreferenceProvider()
	const speakerLabel = m.speakerPrefix()
	const serializerOptions = useMemo<TranscriptExportOptions>(
		() => ({
			content,
			showTimestamps,
			showSpeakers,
			speakerLabel,
			speakerNames,
			title: file?.name ?? '',
			direction: direction ?? preference.textAreaDirection,
			theme: preference.exportOptions.theme,
			provenance,
			tidy,
		}),
		[
			content,
			direction,
			file?.name,
			preference.exportOptions.theme,
			preference.textAreaDirection,
			provenance,
			showSpeakers,
			showTimestamps,
			speakerLabel,
			speakerNames,
			tidy,
		],
	)
	const preview = useMemo(
		() => (enabled ? serializeTranscriptExport(format, segments, summary, serializerOptions) : ''),
		[enabled, format, segments, serializerOptions, summary],
	)
	const renderedPreview = useMemo(
		() =>
			enabled && (format === 'html' || format === 'docx' || format === 'pdf')
				? serializeTranscriptExport('html', segments, summary, serializerOptions)
				: undefined,
		[enabled, format, segments, serializerOptions, summary],
	)

	const copy = useCallback(async () => {
		await clipboard.writeText(preview)
		toast.success(m.exportCopied(), { position: 'bottom-center' })
	}, [preview])

	const save = useCallback(async () => {
		if (!file || (segments.length === 0 && !summary)) return false
		const extension = formatExtensions[format].slice(1)
		const suggestedName = projectExportFilename(file.name, extension)
		let defaultDirectory = await dirname(file.path)
		try {
			defaultDirectory = await downloadDir()
		} catch {
			// Some platforms may not expose a Downloads directory; use the transcript's folder.
		}
		const defaultPath = await join(defaultDirectory, suggestedName)
		const target = await dialog.save({
			filters: [{ name: '', extensions: [extension] }],
			canCreateDirectories: true,
			defaultPath,
		})
		if (!target) return false
		// The guard above narrows `file`, but that narrowing does not reach a nested function.
		const source = file

		try {
			await writeExport(target)
		} catch (error) {
			// Nothing on this chain used to catch, and there is no `unhandledrejection` handler in
			// the app, so a full disk or a refused path produced no toast at all -- the user saw
			// neither success nor failure. That matters most precisely when it fails: the
			// save-failure modal tells the user to export before closing, and an export that
			// silently does nothing loses the transcript it was meant to rescue.
			const detail = error instanceof Error ? error.message : String(error)
			void invoke('log_frontend_error', { scope: 'export', message: `${format}: ${detail}` }).catch(() => undefined)
			toast.error(m.error(), { description: detail, position: 'bottom-center' })
			return false
		}

		toast.success(m.saveSuccess(), {
			description: suggestedName,
			position: 'bottom-center',
			action: { label: m.showInFolder(), onClick: () => openPath({ name: '', path: target }) },
		})
		return true

		async function writeExport(target: string) {
		if (format === 'pdf') {
			const bytes = await transcriptToPdf(segments, summary ?? '', serializerOptions, {
				transcript: m.exportTranscript(),
				summary: m.exportSummary(),
			})
			await fs.writeFile(target, bytes)
		} else if (format === 'docx') {
			const document = await toDocx(source.name, segments, serializerOptions.direction, speakerLabel, {
				content,
				showTimestamps,
				showSpeakers,
				speakerNames,
				summary,
				tidy: serializerOptions.tidy,
				transcriptLabel: m.exportTranscript(),
				summaryLabel: m.exportSummary(),
			})
			await fs.writeFile(target, new Uint8Array(await document.arrayBuffer()))
		} else {
			// This is the exact string shown in the live preview.
			await fs.writeTextFile(target, preview)
		}

		}
	}, [
		content,
		file,
		format,
		preference.textAreaDirection,
		preference.theme,
		preview,
		segments,
		serializerOptions,
		showSpeakers,
		showTimestamps,
		speakerLabel,
		speakerNames,
		summary,
	])

	return { preview, renderedPreview, copy, save }
}
