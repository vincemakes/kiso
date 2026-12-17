import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import type { WireContentBlock, WireInput } from "@vincemakes/kiso-protocol";
import { fmt, t } from "../i18n/index.js";
import { ArrowUp, I, Plus } from "./Icons.js";
import { LinkLine, type Down } from "./LinkLine.js";
import { watchFolders } from "../state/envnote.js";
import type { Attachment, View } from "../state/view.js";
import { AtPicker, atHits, ControlsContext, ModelMenu, TierMenu } from "./ComposerMenus.js";
import { Menu, Row } from "./Menu.js";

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
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const IMAGE_CAP = 5 * 1024 * 1024;
const TEXT_CAP = 256 * 1024;

/** Read a dropped, pasted or chosen file: a picture as base64, a text file as UTF-8 text; anything else is refused in words. */
export async function attach(file: File): Promise<Attachment | string> {
	if (IMAGE_TYPES.has(file.type)) {
		if (file.size > IMAGE_CAP) return fmt(t.attachTooBig, { name: file.name, cap: "5 MB" });
		const bytes = new Uint8Array(await file.arrayBuffer());
		let bin = "";
		for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		return { kind: "image", name: file.name || "pasted.png", mediaType: file.type as Extract<Attachment, { kind: "image" }>["mediaType"], data: btoa(bin) };
	}
	if (file.size > TEXT_CAP) return fmt(t.attachTooBig, { name: file.name, cap: "256 KB" });
	const text = await file.text();
	// a NUL, or the decoder's replacement character, says the bytes are not UTF-8 text
	if (text.includes("\u0000") || text.includes("�")) return fmt(t.attachNotText, { name: file.name });
	return { kind: "file", name: file.name, text };
}

/** The line as the wire takes it: plain text when nothing is attached, else its blocks (the words, the pictures, each file's text). */
function lineOf(text: string, attached: readonly Attachment[]): WireInput {
	if (attached.length === 0) return text;
	const blocks: WireContentBlock[] = text === "" ? [] : [{ type: "text", text }];
	for (const a of attached) blocks.push(a.kind === "image" ? { type: "image", sourceType: "base64", data: a.data, mediaType: a.mediaType } : { type: "text", text: `${a.name}:\n\`\`\`\n${a.text}\n\`\`\`` });
	return blocks;
}

/**
 * The input. Idle: Enter sends. While a run is live the same box adds a line to it (a steer), and Esc or the button stops it.
 * Shift+Enter is a newline; Enter during IME composition is not a send. Pictures and text files come in by paste, by drop, or
 * by `+`; `@` names a file of the folder. The row under the box holds this Work's model, effort and tier. A picture
 * waits in the box, unsent, while the model in use is not known to read images.
 */
export function Composer({ running, suggestion = null, onSend, onSteer, onStop, inline = false, down = null, held = null, hint = null, view, children, end = null }: Props): ReactNode {
	const c = useContext(ControlsContext);
	const [text, setText] = useState(view?.draft?.text ?? "");
	const [attached, setAttached] = useState<readonly Attachment[]>(view?.draft?.attached ?? []);
	useEffect(() => void (view !== undefined && (view.draft = text === "" && attached.length === 0 ? null : { text, attached })), [view, text, attached]);
	const [note, setNote] = useState<string | null>(null);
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
	const ready = (text.trim() !== "" || attached.length > 0) && !blocked;
	const waits = down !== null || held !== null;
	const add = async (list: readonly File[]): Promise<void> => {
		const got = await Promise.all(list.map(attach));
		setAttached((was) => [...was, ...got.filter((g): g is Attachment => typeof g !== "string")]);
		const refused = got.filter((g): g is string => typeof g === "string");
		setNote(refused.length === 0 ? null : refused.join(" "));
	};
	// one row until the line wraps (or something is attached); once grown it stays so until the box is empty, so the wrap cannot flicker
	const [wrapped, setWrapped] = useState(false);
	const grown = inline || wrapped || attached.length > 0 || fresh.length > 0;
	useLayoutEffect(() => {
		const el = box.current;
		if (el === null) return;
		el.style.height = "auto";
		el.style.height = `${el.scrollHeight}px`;
		setWrapped((was) => (text === "" ? false : was || el.scrollHeight > 36));
	}, [text]);
	const submit = (): void => {
		if (!ready || down !== null || held !== null) return;
		const [was, kept] = [text, attached];
		const sent = (running ? onSteer : onSend)(lineOf(text.trim(), attached));
		void Promise.resolve(sent).catch((e: unknown) => (setText((now) => (now === "" ? was : now)), setAttached((now) => (now.length === 0 ? kept : now)), setNote(e instanceof Error ? e.message : String(e))));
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
	const model = c !== null && (c.settings?.profiles.length ?? 0) > 0 ? <ModelMenu c={c} running={running} end={inline} /> : null;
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
			<div className={`box${grown ? " grown" : ""}${drag ? " drag" : ""}`} onDragOver={over} onDragLeave={() => setDrag(false)} onDrop={drop} data-drag={drag ? "1" : "0"} data-grown={grown ? "1" : "0"}>
				{attached.length > 0 || fresh.length > 0 ? (
					<div className="atts" data-kind="attachments">
						{attached.map((a, i) => (
							<span key={`${a.name}-${i}`} className={`att ${a.kind}`} data-attachment={a.kind} title={a.name}>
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
				<textarea
					ref={box}
					rows={1}
					value={text}
					placeholder={hint !== null ? (short ? t.declineHintShort : hint) : running ? t.inputRunning : (suggestion ?? t.inputPlaceholder)}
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
				{inline ? model : null}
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
			{/* settings: plain words under the box; on home the folder is here and the model in the box */}
			<div className={`sline${running ? " busy" : ""}`} data-kind="settings">
				{children}
				{inline ? null : model}
				{c !== null ? <TierMenu c={c} /> : null}
				{end}
			</div>
		</div>
	);
}
