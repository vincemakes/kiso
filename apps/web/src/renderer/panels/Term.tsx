import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import { focusTerm, hasSiteView, openTerm, useModelView } from "../state/siteview.js";

/**
 * The desktop app's terminal (ADR-0068): the person's shell, in a view of its own that main lays over this hole. Opened in the
 * conversation's folder; ⌘J brings the focus to it. Without the app's views there is none (the web app has no Terminal).
 */
export function Term({ id, cwd, work, onId }: { readonly id: string | null; readonly cwd: string | null; readonly work: string; readonly onId: (id: string) => void }): ReactNode {
	const hole = useRef<HTMLDivElement>(null);
	const [failed, setFailed] = useState<string | null>(null);
	useEffect(() => {
		if (id !== null || cwd === null || !hasSiteView()) return;
		void openTerm(cwd, work).then((r) => ("tab" in r ? onId(r.tab) : setFailed(r.error)));
	}, [id, cwd]);
	useModelView(id ?? "", hole);
	useEffect(() => {
		if (id === null) return;
		const key = (e: KeyboardEvent): void => void (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === "j" && focusTerm(id));
		addEventListener("keydown", key);
		return () => removeEventListener("keydown", key);
	}, [id]);
	return (
		<div data-panel-body="term" ref={hole}>
			{failed !== null ? <div className="empty">{failed || t.termFailed}</div> : null}
		</div>
	);
}
