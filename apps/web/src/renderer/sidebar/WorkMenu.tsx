import { useEffect, useRef, useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import type { WorkRow } from "../../shared/history.js";

/** The menu's items in order, each with its key (pressed while the menu is open); null draws a line. */
const KEYS = { pr: "G", link: "L", unlink: "L", pin: "P", unpin: "P", rename: "R", fork: "F", archive: "A", unarchive: "A", delete: "D" } as const;
export type Pick = keyof typeof KEYS;

/** A row's ⋯ menu, laid over the window at the key (the list scrolls, the menu does not clip): a click away or Esc closes it, a
 *  letter picks. */
export function WorkMenu({ row, at, onClose, onPick, prOf }: { readonly row: WorkRow; readonly at: DOMRect; readonly onClose: () => void; readonly onPick: (what: Pick, pr?: string) => void; readonly prOf: (row: WorkRow) => Promise<{ readonly number: number; readonly url: string } | null> }): ReactNode {
	const box = useRef<HTMLDivElement>(null);
	const [pr, setPr] = useState<{ readonly number: number; readonly url: string } | null>(null);
	// the Work's own PR first; else its folder branch's open one, read when the menu opens
	useEffect(() => void (row.pr === undefined && prOf(row).then(setPr, () => undefined)), [row, prOf]);
	const shown = row.pr ?? pr;
	const items: (readonly [Pick, string, boolean?] | null)[] = [
		...(shown !== null ? [["pr", fmt(t.openPr, { n: shown.number })] as const] : []),
		row.pr !== undefined ? ["unlink", fmt(t.unlinkPr, { n: row.pr.number })] : ["link", t.linkPr],
		null,
		row.pinned !== undefined ? ["unpin", t.unpin] : ["pin", t.pin],
		["rename", t.rename],
		...(row.runs > 0 ? [["fork", t.fork] as const] : []),
		null,
		row.archived === true ? ["unarchive", t.unarchive] : ["archive", t.archive],
		["delete", t.deleteWork, true],
	];
	useEffect(() => {
		const away = (e: MouseEvent): void => void (box.current?.contains(e.target as Node) === false && onClose());
		const key = (e: KeyboardEvent): void => {
			if (e.key === "Escape") return onClose();
			const hit = e.metaKey || e.ctrlKey || e.altKey ? undefined : items.find((it) => it !== null && KEYS[it[0]] === e.key.toUpperCase());
			if (hit) (e.preventDefault(), onPick(hit[0], shown?.url));
		};
		addEventListener("mousedown", away);
		addEventListener("keydown", key);
		return () => (removeEventListener("mousedown", away), removeEventListener("keydown", key));
	});
	return (
		<div ref={box} className="menu smenu" data-kind="work-menu" style={{ top: Math.min(at.bottom + 2, innerHeight - 290), left: at.right - 34 }}>
			{items.map((it, i) =>
				it === null ? (
					<div key={i} className="sep" />
				) : (
					<button key={it[0]} className={it[2] === true ? "danger" : ""} data-menu-act={it[0]} onClick={() => onPick(it[0], shown?.url)}>
						{it[1]}
						<kbd>{KEYS[it[0]]}</kbd>
					</button>
				),
			)}
		</div>
	);
}
