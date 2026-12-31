/** What the browser's notice says while the person is elsewhere, a background task's transition in the conversation, and the line an
 * archived Work leaves in the list. */
export const notices = {
	archivedOne: "Archived",
	undo: "Undo",
	noticeWaiting: "Kiso is waiting for you",
	noticeWaitingBody: "{tool} in {folder}",
	noticeDone: "Kiso finished",
	noticeDoneBody: "A Work in {folder} is done",
	taskNotice: { exited: "Background task finished", failed: "Background task failed", stopped: "Background task stopped", unknown: "Lost track of background task", ready: "Background task ready" },
	agentNotice: { exited: "Background agent finished", failed: "Background agent failed", stopped: "Background agent stopped", unknown: "Lost track of background agent", ready: "Background agent ready" },
	noticeExit: "exit {code}",
	didEnded: "{n} background tasks ended",
	didEndedOne: "a background task ended",
	/** the folded line beside "(N failed)": steps refused, or stopped before they finished, which no done word may count */
	didDenied: "({n} denied)",
	didInterrupted: "({n} interrupted)",
	/** a group where nothing ran: what was refused, or stopped before it ran */
	didNone: {
		denied: { shell: ["denied a command", "denied {n} commands"], "*": ["denied an action", "denied {n} actions"] },
		interrupted: { shell: ["interrupted a command", "interrupted {n} commands"], "*": ["interrupted an action", "interrupted {n} actions"] },
	} as Readonly<Record<"denied" | "interrupted", Readonly<Record<string, readonly [string, string]>>>>,
};
