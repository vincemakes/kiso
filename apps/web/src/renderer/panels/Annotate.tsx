import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { addNote, addShot, chipOf, dropNotes, editNote, frozen, notesOf, sawTab, watchNotes, type Box, type Picked } from "../state/comments.js";
import type { Attachment } from "../state/view.js";
import { I } from "../stream/Icons.js";

/**
 * Annotate: the person points at a part of a page in the desktop app's view and says something about it. While it is on, kiso's page
 * stands over the view (the lift, state/siteview.ts: `data-overlay` with `data-veil`, which does not keep the watcher awake) and draws
 * all of it here, never in the page: the outline under the pointer, the box for the words, the numbered pins. A click picks an element and
 * does not reach the page; a wheel goes on to it. Main finds and describes the element (apps/desktop/src/browser/annotate.ts). The
 * comments are the Work's (state/comments.ts) and wait for its next line, shown on the composer's chip.
 */

/** the Work the Workbench is of: its comments are kept under this */
export const NotesWork = createContext("");
export const workOf = (key: string | null, session: string): string => `${key ?? ""} ${session}`;

type Answer<T> = T | null;
async function ask<T>(payload: object): Promise<Answer<T>> {
	const got = (await window.kisoBrowser?.call(payload).catch(() => null)) as (T & { error?: string }) | null | undefined;
	return got === null || got === undefined || got.error !== undefined ? null : got;
}
const place = (b: Box): React.CSSProperties => ({ left: b[0], top: b[1], width: b[2], height: b[3] });

/** The button for a page's bar and the layer for its hole. `why`: why it cannot be on now (Kiso has the page), or null. */
export function useAnnotate(tab: string | null, why: string | null): { readonly button: ReactNode; readonly layer: ReactNode } {
	const [on, setOn] = useState(false);
	useEffect(() => setOn(false), [tab, why]);
	const button =
		tab === null ? null : (
			<button className={`pill annotate${on ? " on" : ""}`} aria-pressed={on} disabled={why !== null} title={why ?? (on ? t.annotate.leave : t.annotate.title)} aria-label={t.annotate.button} onClick={() => setOn(!on)} data-act="annotate">
				<I.note />
				<span className="pl">{t.annotate.button}</span>
			</button>
		);
	return { button, layer: on && tab !== null ? <Layer tab={tab} onLeave={() => setOn(false)} /> : null };
}

function Layer({ tab, onLeave }: { readonly tab: string; readonly onLeave: () => void }): ReactNode {
	const work = useContext(NotesWork);
	const el = useRef<HTMLDivElement>(null);
	const busy = useRef(false);
	const sized = useRef("");
	const { notes } = useSyncExternalStore(watchNotes, () => notesOf(work));
	const mine = notes.filter((n) => n.tab === tab);
	const [hover, setHover] = useState<Box | null>(null);
	const [boxes, setBoxes] = useState<Readonly<Record<string, Box | null>>>({});
	const [draft, setDraft] = useState<{ readonly picked: Picked; readonly words: string; readonly edit?: string } | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const at = (e: { clientX: number; clientY: number }): { x: number; y: number } => ((r) => ({ x: e.clientX - r.left, y: e.clientY - r.top }))(el.current!.getBoundingClientRect());

	// where the comments' elements are now: only while this is on, its tab in view and the window seen; one question at a time, and
	// a page that does not answer (main gives up after a second) leaves the pins where they were
	const look = async (): Promise<void> => {
		if (busy.current || el.current === null || el.current.offsetParent === null || document.visibilityState !== "visible") return;
		// the outline under the pointer is of where the page was: when the view changes size it goes, until the pointer moves again
		const size = `${el.current.clientWidth}x${el.current.clientHeight}`;
		if (size !== sized.current) (sized.current = size, setHover(null));
		busy.current = true;
		// the element a new comment is being written on is followed too, so its outline and box stay on it while the page scrolls
		const fresh = draft !== null && draft.edit === undefined ? draft.picked : null;
		const got = await ask<{ doc: string; boxes: (Box | null)[] }>({ op: "pins", tab, ids: [...mine.map((n) => n.ref), ...(fresh === null ? [] : [fresh.id])] });
		busy.current = false;
		if (got === null) return;
		sawTab(work, tab, got.doc, got.boxes.slice(0, mine.length));
		setBoxes({ ...Object.fromEntries(mine.map((n, i) => [n.id, n.doc === got.doc ? (got.boxes[i] ?? null) : null])), ...(fresh === null ? {} : { draft: fresh.doc === got.doc ? (got.boxes[mine.length] ?? null) : null }) });
	};
	useEffect(() => {
		void look();
		const timer = setInterval(() => void look(), 250);
		return () => clearInterval(timer);
	}, [mine.map((n) => n.id).join(), draft?.picked.id]);
	useEffect(() => el.current?.focus(), []);

	const move = (e: PointerEvent): void => {
		if (draft !== null || busy.current) return;
		busy.current = true;
		void ask<{ box: Box }>({ op: "point", tab, ...at(e), keep: false }).then((got) => ((busy.current = false), setHover(got?.box ?? null)));
	};
	const pick = async (e: PointerEvent): Promise<void> => {
		if (draft !== null || e.target !== el.current) return;
		const got = await ask<Picked>({ op: "point", tab, ...at(e), keep: true });
		if (got !== null) (setOpen(null), setDraft({ picked: got, words: "" }));
	};
	const save = async (): Promise<void> => {
		if (draft === null || draft.words.trim() === "") return;
		setDraft(null);
		if (draft.edit !== undefined) return editNote(work, draft.edit, draft.words);
		const { picked } = draft;
		const id = `${picked.doc}-${picked.id}`;
		addNote(work, { ...picked, id, ref: picked.id, tab, words: draft.words, state: "here" });
		// a picture at each save, with every comment of this page that it shows (state/comments.ts keeps the fewest that show them all):
		// where each stands is asked again right before it, since the page may have scrolled; with no answer, no picture rather than a wrong mark
		const all = [...mine.filter((n) => n.doc === picked.doc), { id, ref: picked.id }];
		const now = await ask<{ doc: string; boxes: (Box | null)[] }>({ op: "pins", tab, ids: all.map((n) => n.ref) });
		const shot = now?.doc === picked.doc ? await ask<{ jpeg: string }>({ op: "picture", tab }) : null;
		const { clientWidth: w, clientHeight: h } = el.current ?? { clientWidth: 0, clientHeight: 0 };
		const seen = (b: Box | null | undefined): b is Box => b != null && b[0] + b[2] > 0 && b[1] + b[3] > 0 && b[0] < w && b[1] < h;
		const pins = all.flatMap((n, i) => ((b) => (seen(b) ? [{ id: n.id, box: b }] : []))(now?.boxes[i]));
		if (shot !== null && w > 0) addShot(work, { tab, jpeg: shot.jpeg, width: w, pins });
	};
	const keys = (e: KeyboardEvent): void => {
		if (e.key === "Escape") (e.stopPropagation(), draft !== null ? setDraft(null) : open !== null ? setOpen(null) : onLeave());
	};
	const shown = notes.find((n) => n.id === open);
	const drafted = draft === null ? null : (boxes[draft.edit ?? "draft"] ?? null);
	// under the element, or over it where the page ends too soon for the box
	const below = (b: Box): React.CSSProperties => ({ left: Math.max(8, Math.min(b[0], (el.current?.clientWidth ?? 0) - 296)), top: b[1] + b[3] + 150 > (el.current?.clientHeight ?? 0) ? Math.max(8, b[1] - 148) : b[1] + b[3] + 8 });

	return (
		<div ref={el} className="annot" data-overlay="annotate" data-veil tabIndex={-1} onPointerMove={move} onPointerLeave={() => setHover(null)} onClick={(e) => void pick(e as unknown as PointerEvent)} onWheel={(e) => void (setHover(null), ask({ op: "wheel", tab, ...at(e), dx: e.deltaX, dy: e.deltaY }).then(look))} onKeyDown={keys} aria-label={t.annotate.title}>
			{draft !== null ? <i className="an-box" style={place(drafted ?? draft.picked.box)} data-field="drafted" /> : hover !== null ? <i className="an-box" style={place(hover)} data-field="outline" /> : null}
			{mine.map((n) => {
				const b = boxes[n.id];
				return b == null ? null : (
					<button key={n.id} className="an-pin" style={{ left: b[0] + b[2], top: b[1] }} onClick={() => (setDraft(null), setOpen(open === n.id ? null : n.id))} aria-label={fmt(t.annotate.pin, { n: notes.indexOf(n) + 1 })} data-pin={notes.indexOf(n) + 1}>
						{notes.indexOf(n) + 1}
					</button>
				);
			})}
			{shown !== undefined && boxes[shown.id] != null ? (
				<div className="an-pop" style={below(boxes[shown.id]!)} data-kind="comment">
					<p>{shown.words}</p>
					<div>
						<button onClick={() => (dropNotes(work, [shown.id]), setOpen(null))} data-act="comment-delete">{t.annotate.del}</button>
						<button onClick={() => (setOpen(null), setDraft({ picked: shown, words: shown.words, edit: shown.id }))} data-act="comment-edit">{t.annotate.edit}</button>
					</div>
				</div>
			) : null}
			{draft !== null ? (
				<div className="an-pop" style={below(drafted ?? draft.picked.box)} data-kind="comment-box">
					<textarea autoFocus value={draft.words} placeholder={t.annotate.placeholder} aria-label={t.annotate.placeholder} onChange={(e) => setDraft({ ...draft, words: e.target.value })} onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), void save())} data-field="comment" />
					<div>
						<button onClick={() => setDraft(null)} data-act="comment-cancel">{t.annotate.cancel}</button>
						<button className="primary" disabled={draft.words.trim() === ""} onClick={() => void save()} data-act="comment-save">{t.annotate.save}</button>
					</div>
				</div>
			) : null}
		</div>
	);
}

/** The composer's chip for the comments that wait, and what goes with them, to be seen before they go and taken out one by one. */
export function CommentsChip({ work, pictures }: { readonly work: string; readonly pictures: boolean }): ReactNode {
	const { notes, shots } = useSyncExternalStore(watchNotes, () => notesOf(work));
	const [open, setOpen] = useState(false);
	const [shown, setShown] = useState<Attachment[] | null>(null);
	useEffect(() => {
		if (!open || notes.length === 0) return setShown(null);
		let live = true;
		void frozen(notes, shots, pictures).then((a) => live && setShown(a));
		return () => void (live = false);
	}, [open, notes, shots, pictures]);
	if (notes.length === 0) return null;
	const words = shown?.[0]?.kind === "file" ? shown[0].text : "";
	return (
		<span className="att comments" data-attachment="comments" onKeyDown={(e) => e.key === "Escape" && open && (e.stopPropagation(), setOpen(false))}>
			<button type="button" className="att-open" aria-expanded={open} onClick={() => setOpen(!open)} data-act="comments">
				<I.note />
				<span>{chipOf(notes)}</span>
			</button>
			<button type="button" className="att-x" aria-label={fmt(t.attachRemove, { name: chipOf(notes) })} onClick={() => (setOpen(false), dropNotes(work, notes.map((n) => n.id)))}>
				<I.close />
			</button>
			{open ? (
				<div role="dialog" className="cpreview" aria-label={t.annotate.preview} data-kind="comments-preview">
					<b>{t.annotate.preview}</b>
					{notes.map((n, i) => (
						<div key={n.id} className="cp-row">
							<span>{`${i + 1}. ${n.words}`}</span>
							<button type="button" aria-label={fmt(t.annotate.remove, { n: i + 1 })} onClick={() => dropNotes(work, [n.id])} data-act="comment-remove">
								<I.close />
							</button>
						</div>
					))}
					{(shown ?? []).flatMap((a, i) => (a.kind === "image" ? [<img key={i} src={`data:image/jpeg;base64,${a.data}`} alt={fmt(t.annotate.picture, { n: i })} data-field="comments-picture" />] : []))}
					<details data-kind="comments-exact">
						<summary>{t.annotate.receives}</summary>
						<pre data-field="comments-text">{words}</pre>
					</details>
				</div>
			) : null}
		</span>
	);
}
