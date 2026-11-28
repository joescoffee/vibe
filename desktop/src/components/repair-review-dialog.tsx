import { m } from '~/paraglide/messages.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Button } from '~/components/ui/button'
import { formatTimestamp, type Segment } from '~/lib/transcript'
import { changedLines } from '~/lib/transcript-repair'

interface RepairReviewDialogProps {
	open: boolean
	onOpenChange: (open: boolean) => void
	/** The transcript as recognized. */
	segments: Segment[]
	/** The proposal: same length, same order, text replaced only where it was accepted. */
	repaired: Segment[]
	onAccept: () => void
	onDiscard: () => void
}

/**
 * Read the repair before taking it.
 *
 * Read-only on purpose, and only the changed lines. Showing the proposal in the editable transcript
 * view instead would have cost one prop, but every edit there writes back to `segments` by index --
 * so a user correcting a line while reading the repair would have been editing the original behind
 * the text on screen. A separate read-only view has no such ambiguity: the transcript is still the
 * transcript until this dialog's Accept says otherwise.
 */
export default function RepairReviewDialog({ open, onOpenChange, segments, repaired, onAccept, onDiscard }: RepairReviewDialogProps) {
	const lines = changedLines(segments, repaired)

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-2xl rounded-2xl border-border/60 bg-card/95 p-6 shadow-xl">
				<DialogHeader>
					<DialogTitle className="text-lg font-semibold">{m.repairReviewTitle()}</DialogTitle>
				</DialogHeader>
				<div className="space-y-4 pt-2">
					<p className="text-xs text-muted-foreground">{m.repairReviewCount({ count: String(lines.length) })}</p>

					<div className="max-h-[50vh] space-y-3 overflow-y-auto pe-1">
						{lines.map((line) => (
							<div key={line.index} className="space-y-1 rounded-xl border border-border/60 bg-background/40 p-3">
								<p className="font-mono text-[11px] text-muted-foreground">{formatTimestamp(line.start, false, '.', false)}</p>
								<p className="text-sm text-muted-foreground line-through decoration-destructive/60">{line.before}</p>
								<p className="text-sm text-foreground">{line.after}</p>
							</div>
						))}
					</div>

					<div className="flex gap-2">
						<Button variant="outline" className="flex-1" onClick={onDiscard}>
							{m.repairDiscard()}
						</Button>
						<Button className="flex-1" onClick={onAccept} disabled={lines.length === 0}>
							{m.repairAccept()}
						</Button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	)
}
