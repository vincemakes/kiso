import { useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { fmt, t } from "../i18n/index.js";
import type { Attached } from "../state/line.js";
import { CopyButton } from "./Answer.js";
import { Picture } from "./Artifacts.js";
import { I } from "./Icons.js";
import { LightboxContext } from "./Lightbox.js";
import { WorkContext } from "./links.js";

/** What the person attached, on its own row above their words: pictures as thumbnails (the lightbox opens one), files as
 *  cards (their type, name and lines; the viewer opens one). */
export function MeAttachments({ pictures, files }: { readonly pictures: readonly string[]; readonly files: readonly Attached[] }): ReactNode {
	const work = useContext(WorkContext);
	const lightbox = useContext(LightboxContext);
	const [open, setOpen] = useState<Attached | null>(null);
	if (pictures.length === 0 && files.length === 0) return null;
	return (
		<div className="me-pics" data-kind="me-pictures">
			{pictures.map((p) => {
				// a line still waiting is not in the log yet: its pictures are drawn from their own bytes
				if (p.startsWith("data:")) return <span key={p} className="me-pic"><img className="me-img" src={p} alt="" /></span>;
				const focus = `log:${work}/${p.slice(4)}`;
				return (
					<button key={p} className="me-pic" onClick={() => lightbox(focus)} data-picture={focus}>
						<Picture focus={focus} className="me-img" />
					</button>
				);
			})}
			{files.map((f, i) => f.path !== undefined ? (
				// by its path: nothing of it is here to open
				<span key={`${i}/${f.name}`} className="me-file by-path" data-file={f.name} data-path={f.path} title={f.path}>
					<span className="me-ft"><I.file /></span>
					<span className="me-fn">
						<b>{f.name}</b>
						<small>{f.path.slice(0, f.path.lastIndexOf("/")) || "/"}</small>
					</span>
				</span>
			) : (
				<button key={`${i}/${f.name}`} className="me-file" onClick={() => setOpen(f)} data-file={f.name} title={f.name}>
					<span className="me-ft">{(f.name.split(".").pop() ?? "").slice(0, 4).toUpperCase() || "TXT"}</span>
					<span className="me-fn">
						<b>{f.name}</b>
						<small>{fmt(t.fileLines, { n: linesOf(f.text) })}</small>
					</span>
				</button>
			))}
			{open !== null ? createPortal(<FileViewer file={open} onClose={() => setOpen(null)} />, document.querySelector(".win")!) : null}
		</div>
	);
}

/** A file's lines: a last newline ends the last line, it does not start another. */
const linesOf = (text: string): number => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);

/** An attached file's text, over the window: its name, lines and Copy; Esc or a click beside it closes it. */
function FileViewer({ file, onClose }: { readonly file: Attached; readonly onClose: () => void }): ReactNode {
	useEffect(() => {
		const key = (e: KeyboardEvent): void => void (e.key === "Escape" && onClose());
		addEventListener("keydown", key);
		return () => removeEventListener("keydown", key);
	}, [onClose]);
	return (
		<div className="fviewer" data-kind="file-viewer" role="dialog" aria-label={file.name} onClick={(e) => e.target === e.currentTarget && onClose()}>
			<div className="fv-box">
				<div className="fv-h">
					<b>{file.name}</b>
					<span>{fmt(t.fileLines, { n: linesOf(file.text) })}</span>
					<CopyButton text={file.text} />
				</div>
				<pre className="fv-text">{file.text}</pre>
			</div>
		</div>
	);
}
