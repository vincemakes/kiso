import { readSessionName, writeSessionName } from "@vincemakes/kiso-runtime/internal";

/**
 * Write a session's auto title (ADR-0067). A title is the model's suggestion, never the person's words: when its write fails (the
 * name file's lock held by another process, an fs error) it is tried once more after `retryMs`, then dropped. It never throws, so a
 * failed write can never become an unhandled rejection that ends the terminal. The person's own name wins: nothing is written over
 * one, before or after. `written` runs once the title is on disk.
 */
export function writeAutoTitle(dir: string, sessionId: string, title: string, written: () => void, retryMs = 5_000): void {
	const attempt = (last: boolean): void => {
		try {
			if (readSessionName(dir, sessionId) !== null) return;
			writeSessionName(dir, sessionId, title);
		} catch {
			if (!last) setTimeout(() => attempt(true), retryMs).unref();
			return;
		}
		written();
	};
	attempt(false);
}
