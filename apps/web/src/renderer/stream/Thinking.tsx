import { useRef, useState, type ReactNode } from "react";
import { fmt, span, t } from "../i18n/index.js";
import type { Thinking as ThinkingItem } from "../state/model.js";
import { Chevron } from "./Icons.js";
import { light } from "./beat.js";
import { useFold } from "./useFold.js";
import { useNow } from "./useNow.js";

/**
 * Thinking: one folded row, "Thinking" and its seconds while it runs, "Thought for N s" after; it opens to the full text. The row
 * carries none of the text (owner 2026-11-03: the paging preview line overlapped the next row; this reverses the preview). No icon: a
 * static sparkle read as "still loading" (owner 2026-11-04); the chevron follows the label.
 */
export function Thinking({ item, open: kept, onOpen }: { readonly item: ThinkingItem; readonly open?: boolean; readonly onOpen?: () => void }): ReactNode {
	const live = item.endedAt === null;
	// opened by hand: kept by its group when it has one, so a group closed and opened again keeps it open; closed, its text is not in the page
	const [mine, setMine] = useState(false);
	const open = kept ?? mine;
	const box = useRef<HTMLDivElement>(null);
	const fold = useFold(open, box);
	const now = useNow(live);
	const started = item.startedAt ?? now;
	const elapsed = (item.endedAt ?? now) - started;
	return (
		<div className={`think ${live ? "thinking" : "done"}${open ? " open" : ""}`} data-kind="thinking">
			<button className="th-h" onClick={onOpen ?? (() => setMine(!open))} aria-expanded={open}>
				<span key={live ? "live" : "done"} ref={live ? light : null} className={`lab${live ? " shimmer" : ""}`}>{live ? t.thinking : fmt(t.thought, { time: span(Math.max(1000, elapsed)) })}</span>
				{live ? <span className="t">{Math.round(elapsed / 1000)}s</span> : null}
				<Chevron />
			</button>
			{fold === "gone" ? null : (
				<div ref={box} className={`th-full${fold === "shut" ? " shut" : ""}`}>
					<div>
						<div className="th-text">{item.text.trim()}</div>
					</div>
				</div>
			)}
		</div>
	);
}
