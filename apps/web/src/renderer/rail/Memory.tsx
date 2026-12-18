import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { MemoryReply } from "../../shared/memory.js";
import { ago, fmt, t } from "../i18n/index.js";
import { changeMemory, fetchMemory } from "../state/desk.js";
import { I } from "../stream/Icons.js";
import { Dialog } from "./GitDialogs.js";

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The memory notes of the repository this Work's folder belongs to (ADR-0065 Amendment 4): the rail's row, there only while there is a
 * note or a file that is not loaded, and the dialog it opens: the list, the selected note, Delete and Edit. The host checks an edit as it
 * checks a note the model writes and says why it refuses one. `version`: changes when the run writes a file and when it ends, so a note
 * it saved is seen; an edit in progress is never replaced by what was read, nor closed without a question.
 */
export function Memory({ wkey, version }: { readonly wkey: string | null; readonly version: string }): ReactNode {
	const [open, setOpen] = useState(false);
	const [memory, setMemory] = useState<MemoryReply | null>(null);
	const [picked, setPicked] = useState<string | null>(null);
	const [edit, setEdit] = useState<{ readonly file: string; readonly was: string; readonly text: string; readonly refused: string | null } | null>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const [leaving, setLeaving] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [unread, setUnread] = useState<string | null>(null); // why the list could not be read again: what is shown may be old
	const box = useRef<HTMLDivElement>(null);
	const pressed = useRef(false); // a press that began on the scrim: a selection dragged out of the dialog ends there and closes nothing
	useEffect(() => {
		let alive = true;
		void fetchMemory(wkey).then((m) => alive && (setMemory(m), setUnread(null)), (e: unknown) => alive && setUnread(why(e)));
		return () => void (alive = false);
	}, [wkey, version, open]);
	const keep = useCallback(() => (setDeleting(null), setLeaving(false), setError(null)), []);
	const shut = useCallback(() => (setOpen(false), setEdit(null), setPicked(null), setLeaving(false)), []);
	const asking = deleting !== null || leaving;
	const dirty = edit !== null && edit.text !== edit.was;
	const close = useCallback((): void => void (busy || asking || (dirty ? setLeaving(true) : shut())), [busy, asking, dirty, shut]);
	useEffect(() => {
		if (!open) return;
		const key = (e: KeyboardEvent): void => void (e.key === "Escape" && !e.isComposing && close());
		addEventListener("keydown", key);
		return () => removeEventListener("keydown", key);
	}, [open, close]);
	useEffect(() => void (open && box.current?.focus()), [open]);
	if (memory === null) return null;
	const { notes, skipped, max, folder } = memory;
	const note = notes.find((n) => n.file === (edit?.file ?? picked)) ?? notes[0];
	const shown = edit?.file ?? note?.file;
	const change = (body: Parameters<typeof changeMemory>[1], done: () => void, refused: (e: string) => void): void => {
		setBusy(true);
		void changeMemory(wkey, body).then((m) => (setMemory(m), done()), (e: unknown) => refused(why(e))).finally(() => setBusy(false));
	};
	const save = (): void => void (edit !== null && change({ save: edit.file, text: edit.text, was: edit.was }, () => (setPicked(edit.file), setEdit(null)), (refused) => setEdit({ ...edit, refused })));
	const dialog = (
		<>
			<div className="dlg-veil" data-kind="memory" role="dialog" aria-modal="true" aria-label={t.mem.title} onMouseDown={(e) => (pressed.current = e.target === e.currentTarget)} onClick={(e) => e.target === e.currentTarget && pressed.current && close()}>
				<div className="mem" ref={box} tabIndex={-1}>
					<div className="mem-h">
						<h3>{t.mem.title}</h3>
						<button className="sbtn" onClick={close} aria-label={t.panelClose} data-act="memory-close">
							<I.close />
						</button>
					</div>
					<div className="mem-id" data-field="memory-identity">
						<span title={memory.identity}>
							{t.mem[memory.proof]} <span className="mono">{memory.identity}</span>
						</span>
						<b data-field="memory-count">{fmt(t.mem.count, { n: notes.length, max })}</b>
					</div>
					{unread === null ? null : <div className="dlg-err" role="alert" data-field="memory-unread">{unread}</div>}
					<div className="mem-cols">
						{notes.length + skipped.length === 0 ? null : (
							<div className="mem-list">
								{notes.map((n, i) => (
									<button key={n.file} className={n.file === shown ? "on" : ""} disabled={edit !== null} onClick={() => setPicked(n.file)} data-note={n.file}>
										<span>
											<b>{n.file}</b>
											<em>{i < max ? n.type : fmt(t.mem.over, { max })}</em>
										</span>
										<small>{n.body.split("\n", 1)[0]}</small>
									</button>
								))}
								{skipped.length === 0 ? null : (
									<div className="mem-skip" data-field="memory-skipped">
										{t.mem.skipped}
										{skipped.map((s) => (
											<div key={s.file}>
												<span className="mono">{s.file}</span> {s.reason}
											</div>
										))}
									</div>
								)}
							</div>
						)}
						{shown === undefined ? <div className="mem-none" data-field="memory-empty">{t.mem.none}</div> : (
							<div className="mem-note" data-open-note={shown}>
								<h4>{shown}</h4>
								<div className="mem-path mono" data-field="memory-path">{`${folder}/${shown}`}</div>
								{note?.file === shown ? <div className="mem-when" title={new Date(note.modified).toLocaleString()}>{fmt(t.mem.modified, { when: ago(note.modified, Date.now()) })}</div> : null}
								{edit !== null ? (
									<>
										<textarea className="dlg-in mem-edit" aria-label={t.mem.edit} value={edit.text} disabled={busy} autoFocus spellCheck={false} onChange={(e) => setEdit({ ...edit, text: e.target.value })} data-field="memory-edit" />
										{edit.refused === null ? null : <div className="dlg-err" role="alert" data-field="memory-refused">{fmt(t.mem.refused, { why: edit.refused })}</div>}
										<div className="dlg-btns">
											<button disabled={busy} onClick={() => setEdit(null)} data-act="memory-cancel">{t.cancel}</button>
											<button className="go" disabled={busy} onClick={save} data-act="memory-save">{t.mem.save}</button>
										</div>
									</>
								) : note !== undefined ? (
									<>
										<div className="dlg-btns">
											<button onClick={() => setEdit({ file: note.file, was: note.text, text: note.text, refused: null })} data-act="memory-edit">{t.mem.edit}</button>
											<button className="danger" onClick={() => setDeleting(note.file)} data-act="memory-delete">{t.mem.delete}</button>
										</div>
										<div className="mem-body" data-field="memory-body">{note.body}</div>
									</>
								) : null}
							</div>
						)}
					</div>
				</div>
			</div>
			{deleting === null ? null : (
				<Dialog kind="memory" danger title={fmt(t.deleteTitle, { title: deleting })} sub={`${folder}/${deleting}`} busy={busy} error={error} confirm={t.mem.delete} onCancel={keep} onConfirm={() => change({ forget: deleting }, keep, setError)}>
					<p className="dlg-p">{t.mem.deleteWhat}</p>
				</Dialog>
			)}
			{leaving && edit !== null ? (
				<Dialog kind="memory-leave" danger title={t.mem.leave} sub={edit.file} busy={false} error={null} confirm={t.mem.discard} onCancel={keep} onConfirm={shut}>
					<p className="dlg-p">{t.mem.leaveWhat}</p>
				</Dialog>
			) : null}
		</>
	);
	return (
		<>
			{notes.length + skipped.length === 0 ? null : (
				<button className="r-row r-grp" onClick={() => setOpen(true)} data-act="memory">
					<span className="r-ic">
						<I.memory />
					</span>
					<span className="r-nm">{t.mem.title}</span>
				</button>
			)}
			{/* over the window, not in the rail: the rail clips what it holds; `.win` is also what a phone's keyboard shortens */}
			{open ? createPortal(dialog, document.querySelector(".win")!) : null}
		</>
	);
}
