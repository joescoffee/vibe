import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { chunkLines, connectionFor, createClient, fillPrompt, type AiClient } from '~/lib/ai'
import { applyRepairs, numberedLines, repairTally, type RepairVerdict } from '~/lib/transcript-repair'
import type { Segment } from '~/lib/transcript'
import { usePreferenceProvider } from '~/providers/preference'
import type { Job, TranscribeQueue } from './use-transcribe-queue'

export interface RepairReport {
	accepted: number
	rejected: number
	tally: Record<RepairVerdict, number>
}

export interface TermRepair {
	/** The repair task is switched on in settings. */
	enabled: boolean
	/** Job ids currently waiting on the model. */
	pending: Record<string, boolean>
	/** Parts finished so far, for a transcript repaired in several requests. */
	progress: Record<string, { done: number; total: number }>
	/** What the last run of each job accepted and refused, until the repair is accepted or dropped. */
	reports: Record<string, RepairReport>
	/** Propose a repair for a job. Stores it beside the transcript; never over it. */
	repair: (job: Job) => Promise<boolean>
	/** Accept the stored repair. */
	accept: (job: Job) => void
	/** Throw the stored repair away and keep the transcript as recognized. */
	discard: (job: Job) => void
}

/**
 * Runs the AI repair task over a finished transcript.
 *
 * The model's reply is never trusted: `applyRepairs` judges it line by line and keeps only what
 * passed, so this hook's job is to send the right pieces, in the right order, and to report what
 * was refused rather than hide it. A run that accepts nothing is a successful run with an honest
 * answer -- it says the model proposed nothing this transcript could use.
 *
 * Chunking matters more here than for a summary. A summary of part 3 is still a summary; a repair
 * of part 3 has to come back as the same lines, so the line numbers restart per chunk and the
 * results are stitched by offset. Getting that wrong would attach repaired text to the wrong
 * timestamps, which is why the numbering is local and the offset is explicit.
 */
export function useTermRepair(queue: TranscribeQueue): TermRepair {
	const preference = usePreferenceProvider()
	const [pending, setPending] = useState<Record<string, boolean>>({})
	const [progress, setProgress] = useState<Record<string, { done: number; total: number }>>({})
	const [reports, setReports] = useState<Record<string, RepairReport>>({})
	const inFlight = useRef<Set<string>>(new Set())

	const task = preference.ai.tasks.repair
	// Not `preference.ai.connection`: this task may be pinned somewhere else, and by default it is
	// -- to Ollama, so turning it on never starts sending whole transcripts to a paid API just
	// because that is where summaries run.
	const connection = useMemo(() => connectionFor(preference.ai, 'repair'), [preference.ai])
	const client = useMemo<AiClient>(() => createClient(connection), [connection])

	const clearReport = useCallback(
		(jobId: string) =>
			setReports((previous) => {
				if (!(jobId in previous)) return previous
				const next = { ...previous }
				delete next[jobId]
				return next
			}),
		[],
	)

	const repair = useCallback(
		async (job: Job) => {
			const template = task.prompt
			if (!template.trim() || !job.segments.length || inFlight.current.has(job.id)) return false
			inFlight.current.add(job.id)
			setPending((previous) => ({ ...previous, [job.id]: true }))
			clearReport(job.id)
			try {
				// One line per segment, so a chunk boundary is always a segment boundary and a returned
				// line always has exactly one segment it can belong to.
				const lines = job.segments.map((segment, index) => `${index + 1}\t${segment.text.replace(/\s*\n\s*/g, ' ').trim()}`)
				const frame = fillPrompt(template, { transcript: '' })
				const chunks = chunkLines(lines, frame, connection.contextTokens)
				const repaired: Segment[] = []
				const verdicts: RepairVerdict[] = []
				let offset = 0
				for (const [index, chunk] of chunks.entries()) {
					setProgress((previous) => ({ ...previous, [job.id]: { done: index, total: chunks.length } }))
					const count = chunk === '' ? 0 : chunk.split('\n').length
					const slice = job.segments.slice(offset, offset + count)
					const reply = await client.ask(fillPrompt(template, { transcript: numberedLines(slice.map((segment) => segment.text)) }))
					const outcome = applyRepairs(slice, reply)
					repaired.push(...outcome.segments)
					verdicts.push(...outcome.verdicts)
					offset += count
				}
				setProgress((previous) => ({ ...previous, [job.id]: { done: chunks.length, total: chunks.length } }))
				// A chunk count that disagrees with the segment count means the split and the slice
				// drifted apart, and a repair whose lines might not match their timestamps is worse
				// than no repair at all.
				if (repaired.length !== job.segments.length) throw new Error(`repaired ${repaired.length} of ${job.segments.length} lines`)
				const tally = repairTally(verdicts)
				const accepted = tally.accepted
				const rejected = verdicts.length - tally.accepted - tally.unchanged - tally.missing
				setReports((previous) => ({ ...previous, [job.id]: { accepted, rejected, tally } }))
				if (accepted === 0) {
					queue.setJobRepairedSegments(job.id, [])
					toast.info(m.repairNothing(), { position: 'bottom-center' })
					return true
				}
				queue.setJobRepairedSegments(job.id, repaired)
				toast.success(m.repairProposed({ accepted: String(accepted), rejected: String(rejected) }), { position: 'bottom-center' })
				return true
			} catch (error) {
				console.error('repair failed:', error)
				toast.error(m.repairFailed(), { position: 'bottom-center' })
				return false
			} finally {
				inFlight.current.delete(job.id)
				setPending((previous) => {
					const next = { ...previous }
					delete next[job.id]
					return next
				})
				setProgress((previous) => {
					const next = { ...previous }
					delete next[job.id]
					return next
				})
			}
		},
		[task.prompt, connection.contextTokens, client, queue, clearReport],
	)

	const accept = useCallback(
		(job: Job) => {
			queue.applyJobRepair(job.id)
			clearReport(job.id)
		},
		[queue, clearReport],
	)

	const discard = useCallback(
		(job: Job) => {
			queue.setJobRepairedSegments(job.id, [])
			clearReport(job.id)
		},
		[queue, clearReport],
	)

	return { enabled: task.enabled, pending, progress, reports, repair, accept, discard }
}
