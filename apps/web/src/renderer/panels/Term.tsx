import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import { focusTerm, hasSiteView, openTerm, themeTerms, useModelView } from "../state/siteview.js";

/**
 * A terminal of the desktop app (ADR-0068): the person's shell, in a view of its own that main lays over this hole, drawn in the
 * panel's own colours. Opened in the conversation's folder, once for its tab; ⌘J brings the focus to it. Without the app's views there
 * is none (the web app has no Terminal).
 */
export function Term({ id, failed: why, at, cwd, work, onId }: { readonly id: string | null; readonly failed?: string | undefined; readonly at: number; readonly cwd: string | null; readonly work: string; readonly onId: (id: string) => void }): ReactNode {
	const hole = useRef<HTMLDivElement>(null);
	const [failed, setFailed] = useState<string | null>(why ?? null);
	useEffect(() => {
		if (id !== null || why !== undefined || cwd === null || !hasSiteView()) return;
		void openTerm(cwd, work, at, onId, setFailed);
	}, [id, cwd]);
	useModelView(id ?? "", hole);
	// Kiso's own light or dark, and the system's, reach the terminal
	useEffect(() => {
		const el = hole.current;
		if (el === null || !hasSiteView()) return;
		const again = (): void => themeTerms(el);
		again();
		const seen = new MutationObserver(again);
		seen.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
		const system = matchMedia("(prefers-color-scheme: dark)");
		system.addEventListener("change", again);
		return () => (seen.disconnect(), system.removeEventListener("change", again));
	}, []);
	useEffect(() => {
		if (id === null) return;
		const key = (e: KeyboardEvent): void => void (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === "j" && focusTerm(id));
		addEventListener("keydown", key);
		return () => removeEventListener("keydown", key);
	}, [id]);
	return (
		<div data-panel-body="term" ref={hole}>
			{(why ?? failed) !== null ? <div className="empty">{[t.side.termFailed, why ?? failed].filter(Boolean).join(" ")}</div> : null}
		</div>
	);
}
