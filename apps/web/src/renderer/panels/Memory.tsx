import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { MemoryReply } from "../../shared/memory.js";
import { ago, fmt, t } from "../i18n/index.js";
import { changeMemory, fetchMemory } from "../state/desk.js";
import { Dialog } from "../rail/GitDialogs.js";

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The memory notes of the repository this Work's folder belongs to (ADR-0065 Amendment 2): the list, the selected note in full, Delete
 * and Edit. The host checks an edit as it checks a note the model writes and says why it refuses one. `version`: changes when a run
 * ends, so a note the run saved is listed; an edit in progress is never replaced by what was read.
 */
export function Memory({ wkey, version }: { readonly wkey: string | null; readonly version: string }): ReactNode {
	const [memory, setMemory] = useState<MemoryReply | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [picked, setPicked] = useState<string | null>(null);
	const [edit, setEdit] = useState<{ readonly file: string; readonly was: string; readonly text: string; readonly refused: string | null } | null>(null);
	const [deleting, setDeleting] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		let alive = true;
		void fetchMemory(wkey).then((m) => alive && (setMemory(m), setFailed(null)), (e: unknown) => alive && setFailed(why(e)));
		return () => void (alive = false);
	}, [wkey, version]);
	const keep = useCallback(() => (setDeleting(null), setError(null)), []);
	if (memory === null) return <div className="empty" data-panel-body="memory">{failed ?? t.loading}</div>;
	const { notes, skipped, max, folder } = memory;
	const note = notes.find((n) => n.file === (edit?.file ?? picked)) ?? notes[0];
	const change = (body: Parameters<typeof changeMemory>[1], done: () => void, refused: (e: string) => void): void => {
		setBusy(true);
		void changeMemory(wkey, body).then((m) => (setMemory(m), done()), (e: unknown) => refused(why(e))).finally(() => setBusy(false));
	};
	const save = (): void => void (edit !== null && change({ save: edit.file, text: edit.text, was: edit.was }, () => (setPicked(edit.file), setEdit(null)), (refused) => setEdit({ ...edit, refused })));
	return (
		<div className="mem" data-panel-body="memory">
			<div className="mem-id" data-field="memory-identity">
				<span title={memory.identity}>
					{t.mem[memory.proof]} <span className="mono">{memory.identity}</span>
				</span>
				<b data-field="memory-count">{fmt(t.mem.count, { n: notes.length, max })}</b>
			</div>
			{notes.length === 0 && edit === null ? <div className="empty" data-field="memory-empty">{t.mem.none}</div> : null}
			<div className="mem-cols">
				<div className="mem-list">
					{notes.map((n, i) => (
						<button key={n.file} className={n === note ? "on" : ""} disabled={edit !== null} onClick={() => setPicked(n.file)} data-note={n.file}>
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
				{edit !== null ? (
					<div className="mem-note">
						<b className="mem-name">{edit.file}</b>
						<textarea className="dlg-in mem-edit" rows={12} aria-label={t.mem.edit} value={edit.text} disabled={busy} autoFocus spellCheck={false} onChange={(e) => setEdit({ ...edit, text: e.target.value })} data-field="memory-edit" />
						{edit.refused === null ? null : <div className="dlg-err" role="alert" data-field="memory-refused">{fmt(t.mem.refused, { why: edit.refused })}</div>}
						<div className="dlg-btns">
							<button disabled={busy} onClick={() => setEdit(null)} data-act="memory-cancel">{t.cancel}</button>
							<button className="go" disabled={busy} onClick={save} data-act="memory-save">{t.mem.save}</button>
						</div>
					</div>
				) : note !== undefined ? (
					<div className="mem-note" data-open-note={note.file}>
						<b className="mem-name">{note.file}</b>
						<div className="pnote" title={new Date(note.modified).toLocaleString()}>{fmt(t.mem.modified, { type: note.type, when: ago(note.modified, Date.now()) })}</div>
						<div className="mem-body" data-field="memory-body">{note.body}</div>
						<div className="mem-path mono" data-field="memory-path">{`${folder}/${note.file}`}</div>
						<div className="dlg-btns">
							<button onClick={() => setDeleting(note.file)} data-act="memory-delete">{t.mem.delete}</button>
							<button onClick={() => setEdit({ file: note.file, was: note.text, text: note.text, refused: null })} data-act="memory-edit">{t.mem.edit}</button>
						</div>
					</div>
				) : null}
			</div>
			{/* over the window: inside the panel (which animates) the veil would cover the panel alone */}
			{deleting === null ? null : createPortal(
				<Dialog kind="memory" danger title={fmt(t.deleteTitle, { title: deleting })} sub={`${folder}/${deleting}`} busy={busy} error={error} confirm={t.mem.delete} onCancel={keep} onConfirm={() => change({ forget: deleting }, keep, setError)}>
					<p className="dlg-p">{t.mem.deleteWhat}</p>
				</Dialog>,
				document.body,
			)}
		</div>
	);
}
