import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { isPhone } from "../state/phone.js";
import type { WireInput } from "@vincemakes/kiso-protocol";
import { fmt, t } from "../i18n/index.js";
import { ArrowUp, I, Plus } from "./Icons.js";
import { LinkLine, type Down } from "./LinkLine.js";
import { attach, lineOf, refusal } from "../state/attach.js";
import { useBox } from "../state/box.js";
import { watchFolders } from "../state/envnote.js";
import type { Attachment, View } from "../state/view.js";
import { AtPicker, atHits, ControlsContext, ModelMenu, TierMenu } from "./ComposerMenus.js";
import { NoModelCard } from "./ModelCards.js";
import { openModelSheet } from "../home/ModelSheet.js";
import { Menu, Row } from "./Menu.js";
import { KeyContext, WorkContext } from "./links.js";
import { CommentsChip, workOf } from "../panels/Annotate.js";
import { dropNotes, frozen, notesOf, putBack, watchNotes } from "../state/comments.js";

interface Props {
	readonly running: boolean;
	/** the line the person may send next: the empty box's placeholder, Tab takes it */
	readonly suggestion?: string | null;
	/** a refusal rejects: the line goes back into the box with the host's words, never lost */
	readonly onSend: (input: WireInput) => void | Promise<void>;
	readonly onSteer: (input: WireInput) => void | Promise<void>;
	/** a reason the line cannot go yet (a verdict is waiting): typing works, Send waits, the reason is shown */
	readonly held?: string | null;
	/** ADR-0062 S3: the box's placeholder while an approval waits (typing declines it) */
	readonly hint?: string | null;
	readonly onStop: () => void;
	/** the connection is down: the line says so, and Send waits (typing does not) */
	readonly down?: Down | null;
	/** the Work's memo: the line not yet sent is kept in it, and comes back with the Work */
	readonly view?: View;
	/** the home screen draws the box in the middle, with the tray under it */
	readonly inline?: boolean;
	readonly children?: ReactNode;
	/** at the right end of the line under the box */
	readonly end?: ReactNode;
}

const NONE: readonly string[] = [];
const nameOf = (path: string): string => path.split(/[\\/]/).pop() || path;

/**
 * The input. Idle: Enter sends. While a run is live the same box adds a line to it (a steer), and Esc or the button stops it.
 * Shift+Enter is a newline; Enter during IME composition is not a send. Pictures and files come in by paste, by drop, or
 * by `+` (state/attach.ts); `@` names a file of the folder. The row under the box holds where the Work is, its tier, model and effort. A picture
 * waits in the box, unsent, while the model in use is not known to read images.
 */
export function Composer({ running, suggestion = null, onSend, onSteer, onStop, inline = false, down = null, held = null, hint = null, view, children, end = null }: Props): ReactNode {
	const c = useContext(ControlsContext);
	const { text, attached, waiting, setText, setAttached, setWaiting } = useBox(view); // the line, its attachments and a held Send: the Work's, not this box's
	const [note, setNote] = useState<string | null>(null);
	// the comments on a page that wait for this line (panels/Annotate.tsx): they go with it, and are let go of only once it has gone
	const work = workOf(useContext(KeyContext), useContext(WorkContext));
	const { notes, shots } = useSyncExternalStore(watchNotes, () => notesOf(work));
	// folders added since the last message: a view of what has happened already, so they alone are nothing to send
	const fresh = useSyncExternalStore(watchFolders, () => c?.folders.fresh() ?? NONE);
	const [drag, setDrag] = useState(false);
	const [at, setAt] = useState<{ readonly query: string; readonly from: number; readonly active: number } | null>(null);
	const [files, setFiles] = useState<readonly string[] | null>(null);
	const box = useRef<HTMLTextAreaElement>(null);
	// S3's hint whole when it fits the box, else its short form: measured again whenever the box's width changes
	const [short, setShort] = useState(false);
	useLayoutEffect(() => {
		const el = box.current;
		if (el === null || hint === null) return;
		const fit = (): void => ((c) => (c.font = getComputedStyle(el).font, setShort(c.measureText(hint).width > el.clientWidth - 4)))(document.createElement("canvas").getContext("2d")!);
		const watch = new ResizeObserver(fit);
		return (watch.observe(el), () => watch.disconnect());
	}, [hint]);
	const root = useRef<HTMLDivElement>(null);
	useEffect(() => setFiles(null), [c?.envVersion]);
	// a waiting steer taken back to edit comes back into the box, after whatever is already being typed
	useEffect(() => {
		const back = (e: Event): void => {
			// a waiting steer taken back (its text), or a rewound line (its text and its attachments, ADR-0062 § 10b)
			// and what the Workbench shows the model, with why when a picture could not be taken
			const d = (e as CustomEvent<string | { text: string; attached: readonly Attachment[]; note?: string }>).detail;
			setText((now) => [now, typeof d === "string" ? d : d.text].filter((x) => x !== "").join("\n"));
			if (typeof d === "string") return;
			setAttached((now) => [...now, ...d.attached]);
			if (d.note !== undefined) setNote(d.note);
		};
		addEventListener("kiso:restore", back);
		return () => removeEventListener("kiso:restore", back);
	}, []);
	// finding #54: lines that could not be sent come back here too, with a note that stays until the person sends or attaches something
	useEffect(() => {
		const back = view?.back ?? null;
		if (view === undefined || back === null) return;
		view.back = null;
		setText((now) => [now, back.text].filter((x) => x !== "").join("\n\n"));
		setAttached((now) => [...now, ...back.attached]);
		setNote(t.backInBox);
	});
	// the stream above keeps clear of the docked composer: its height, as --comp-h, sets where the stream ends
	useLayoutEffect(() => {
		const el = root.current;
		if (inline || el === null) return;
		const set = (): void => document.documentElement.style.setProperty("--comp-h", `${el.offsetHeight}px`);
		set();
		const ro = new ResizeObserver(set);
		ro.observe(el);
		return () => void (ro.disconnect(), document.documentElement.style.removeProperty("--comp-h"));
	}, [inline]);
	const pick = useRef<HTMLInputElement>(null);
	const profile = c?.settings?.profiles.find((p) => p.name === c.settings?.profile) ?? null;
	const pictures = attached.some((a) => a.kind === "image") && profile !== null;
	const blocked = pictures && profile!.images === false;
	const ready = (text.trim() !== "" || attached.length > 0 || notes.length > 0) && !blocked;
	const waits = down !== null || held !== null;
	const add = async (list: readonly File[]): Promise<void> => {
		const got = await Promise.all(list.map(attach));
		setAttached((was) => [...was, ...got.filter((g): g is Attachment => typeof g !== "string")]);
		setNote(refusal(got.filter((g): g is string => typeof g === "string")));
	};
	// one row until the line wraps (or something is attached); once grown it stays so until the box is empty, so the wrap cannot flicker
	const [wrapped, setWrapped] = useState(false);
	const grown = inline || wrapped || attached.length > 0 || fresh.length > 0 || notes.length > 0;
	const placeholder = hint !== null ? (short ? t.declineHintShort : hint) : running ? (isPhone() ? t.inputRunningTap : t.inputRunning) : (suggestion ?? t.inputPlaceholder);
	useLayoutEffect(() => {
		const el = box.current;
		if (el === null) return;
		el.style.height = "auto";
		el.style.height = `${el.scrollHeight}px`;
		setWrapped((was) => (text === "" ? false : was || el.scrollHeight > 36));
	}, [text]);
	// plan 2026-12-20 section 3: with no model to answer, Send makes no request; the line stays here, a card says why, and the line goes
	// by itself, once, as soon as a model can run (one added, or the demo started). A Send before the settings are known is held
	// ("unknown"), the settings are asked for again (a first read can fail), and the first settings seen after it decide; none in
	// 10 s and the line stays with the composer's note. Decided on every render, so no change of value has to be caught.
	const settings = c?.settings ?? null;
	const noModel = settings?.setup === "noprofile" || settings?.setup === "signin";
	// A line that Send would not take now (the link is down, a verdict waits) stays held until it does: let go of, it would be lost to the person.
	useEffect(() => {
		if (waiting === null || settings === null || waits) return;
		if (noModel) return void (waiting !== "model" && setWaiting("model"));
		setWaiting(null);
		submit();
	});
	useEffect(() => {
		if (waiting !== "unknown") return;
		c?.reread();
		const late = setTimeout(() => (setWaiting(null), setNote(t.cantReachNow)), 10_000);
		return () => clearTimeout(late);
	}, [waiting]);
	const submit = (): void => {
		if (!ready || down !== null || held !== null) return;
		if (c != null && (settings === null || noModel) && !running) return setWaiting(settings === null ? "unknown" : "model");
		const [was, kept, sending] = [text, attached, notes];
		const go = (more: readonly Attachment[]): Promise<void> => Promise.resolve((running ? onSteer : onSend)(lineOf(was.trim(), [...kept, ...more])));
		const done = sending.length === 0 ? go([]) : frozen(sending, shots, profile?.images !== false).then(go);
		// the comments leave the box with the line, so a second Enter has none to send; a refused line brings them back
		dropNotes(work, sending.map((n) => n.id));
		void done.catch((e: unknown) => (putBack(work, sending, shots), setText((now) => (now === "" ? was : now)), setAttached((now) => (now.length === 0 ? kept : now)), setNote(e instanceof Error ? e.message : String(e))));
		setText("");
		setAttached([]);
		setNote(null);
	};
	// `@` right before the caret (at the start or after a space) opens the picker on what follows it
	const watchAt = (el: HTMLTextAreaElement): void => {
		const m = /(^|\s)@([^\s@]*)$/.exec(el.value.slice(0, el.selectionStart));
		if (m === null || c === null) return setAt(null);
		setAt({ query: m[2] ?? "", from: el.selectionStart - (m[2] ?? "").length - 1, active: 0 });
		if (files === null) void c.atFiles().then(setFiles, () => setFiles([]));
	};
	const choose = (path: string): void => {
		if (at === null || box.current === null) return;
		const el = box.current;
		const next = `${text.slice(0, at.from)}@${path} ${text.slice(el.selectionStart)}`;
		setText(next);
		setAt(null);
		requestAnimationFrame(() => (el.focus(), (el.selectionStart = el.selectionEnd = at.from + path.length + 2)));
	};
	const key = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
		if (at !== null && files !== null) {
			const hits = atHits(files, at.query);
			if (e.key === "ArrowDown" || e.key === "ArrowUp") return (e.preventDefault(), setAt({ ...at, active: (at.active + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % Math.max(1, hits.length) }));
			if ((e.key === "Enter" || e.key === "Tab") && hits[at.active] !== undefined) return (e.preventDefault(), choose(hits[at.active]!));
			if (e.key === "Escape") return (e.preventDefault(), setAt(null));
		}
		if (e.key === "Tab" && !e.shiftKey && !running && suggestion != null && text === "") return (e.preventDefault(), setText(suggestion));
		if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
			e.preventDefault();
			submit();
		} else if (e.key === "Escape") onStop(); // also just after a send, before the page has seen the run start (the store waits for it)
	};
	const paste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
		const list = Array.from(e.clipboardData.files);
		if (list.length === 0) return; // text pastes as text, the browser's own way
		e.preventDefault();
		void add(list);
	};
	const over = (e: DragEvent): void => {
		if (![...e.dataTransfer.types].includes("Files")) return;
		e.preventDefault();
		setDrag(true);
	};
	const drop = (e: DragEvent): void => {
		e.preventDefault();
		setDrag(false);
		void add(Array.from(e.dataTransfer.files));
	};
	const model = c !== null && (c.settings?.profiles.length ?? 0) > 0 ? <ModelMenu c={c} running={running} end /> : null;
	return (
		<div ref={root} className={`comp${inline ? " inline" : ""}`} data-kind="composer">
			{/* every note is one quiet line above the box */}
			{down !== null ? <LinkLine down={down} /> : null}
			{blocked ? (
				<div className="cwarn" data-kind="images-held">
					<I.image />
					<span>{fmt(t.imagesHeld, { model: profile?.model ?? "" })}</span>
				</div>
			) : held !== null ? (
				<div className="cquiet" data-kind="held">
					{held}
				</div>
			) : pictures && profile!.images === null ? (
				<div className="cquiet" data-kind="images-unknown">
					{fmt(t.imagesMaybe, { model: profile!.model })}
				</div>
			) : null}
			{note !== null ? <div className="cnote" data-kind="attach-note">{note}</div> : null}
			{waiting === "model" ? <NoModelCard onDemo={() => c?.reread()} /> : null}
			<div className={`box${grown ? " grown" : ""}${drag ? " drag" : ""}`} onDragOver={over} onDragLeave={() => setDrag(false)} onDrop={drop} data-drag={drag ? "1" : "0"} data-grown={grown ? "1" : "0"}>
				{attached.length > 0 || fresh.length > 0 || notes.length > 0 ? (
					<div className="atts" data-kind="attachments">
						<CommentsChip work={work} pictures={profile?.images !== false} />
						{attached.map((a, i) => (
							<span key={`${a.name}-${i}`} className={`att ${a.kind === "image" ? "image" : "file"}`} data-attachment={a.kind} title={a.kind === "file" ? a.name : (a.path ?? a.name)}>
								{a.kind === "image" ? <img src={`data:${a.mediaType};base64,${a.data}`} alt="" /> : <><I.file /><span>{a.name}</span></>}
								<button type="button" className="att-x" aria-label={fmt(t.attachRemove, { name: a.name })} onClick={() => setAttached(attached.filter((_, j) => j !== i))}>
									<I.close />
								</button>
							</span>
						))}
						{fresh.map((path) => (
							<span key={path} className="att folder" data-attachment="folder" title={path}>
								<I.folder /><span>{nameOf(path)}</span>
								<button type="button" className="att-x" aria-label={fmt(t.attachRemove, { name: nameOf(path) })} onClick={() => void c?.folders.drop(path).then(setNote)}>
									<I.close />
								</button>
							</span>
						))}
					</div>
				) : null}
				<input ref={pick} type="file" multiple hidden onChange={(e) => (void add(Array.from(e.target.files ?? [])), (e.target.value = ""))} />
				<Menu act="add" className="round" label={<Plus />} title={t.addTitle}>
					{(close) => (
						<>
							<Row icon={<I.clip />} name={t.addFiles} data-add="file" onPick={() => (close(), pick.current?.click())} />
							{c === null ? null : <Row icon={<I.folder />} name={t.envAddFolder} data-add="folder" onPick={() => (close(), void c.folders.add().then(setNote))} />}
							<Row icon={<I.at />} name={t.addAt} note={t.addAtNote} data-add="at" onPick={() => (close(), setText(`${text}${text === "" || text.endsWith(" ") ? "" : " "}@`), requestAnimationFrame(() => box.current !== null && (box.current.focus(), watchAt(box.current))))} />
						</>
					)}
				</Menu>
				{/* the empty one-row box draws its placeholder here: a textarea's own cannot end in an ellipsis */}
				{text === "" && !grown ? <span className="cph" aria-hidden="true">{placeholder}</span> : null}
				<textarea
					ref={box}
					rows={1}
					value={text}
					placeholder={placeholder}
					data-suggestion={suggestion ?? undefined}
					onChange={(e) => {
						setText(e.target.value);
						watchAt(e.target);
					}}
					onKeyDown={key}
					onPaste={paste}
					onBlur={() => setAt(null)}
				/>
				{at !== null && files !== null ? <AtPicker query={at.query} files={files} active={at.active} onActive={(active) => setAt({ ...at, active })} onPick={choose} /> : null}
				{running && !ready ? (
					<button className="sendb run" aria-label={t.stop} onClick={onStop} data-act="stop">
						<i />
					</button>
				) : (
					<button className={`sendb${ready && !waits ? " ready" : ""}`} aria-label={t.send} onClick={submit} data-act="send" disabled={blocked || waits} title={down?.text ?? held ?? undefined}>
						<ArrowUp />
					</button>
				)}
			</div>
			{/* under the box, in plain words (owner 2026-12-18): where the Work is on the left (home/Where.tsx); the tier, the model and its effort on the right */}
			<div className={`sline${running ? " busy" : ""}`} data-kind="settings">
				{children}
				<i className="sgap" />
				{end}
				{c !== null ? <TierMenu c={c} /> : null}
				{noModel ? (
					<span className="nomodel-line" data-kind="no-model-line">
						<span className="nm-yet">{t.noModelYet} · </span><button className="lk" onClick={() => openModelSheet()} data-act="add-model">{t.addModel}</button>
					</span>
				) : (
					model
				)}
			</div>
		</div>
	);
}
