import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FileReply } from "../../shared/files.js";
import { fmt, t } from "../i18n/index.js";
import { fetchFile, Refused } from "../state/api.js";
import type { State } from "../state/model.js";
import { changesOf, IMAGE, writesOf } from "../state/panels.js";
import { hasSiteView, useSiteView } from "../state/siteview.js";
import type { Mode } from "../state/sides.js";
import { Markdown } from "../stream/Answer.js";
import { I } from "../stream/Icons.js";
import { useImageSrc, usePreview } from "../stream/Artifacts.js";
import { ChangeView } from "./Changes.js";
import { OpenIn } from "./OpenIn.js";
import { coloured } from "./tokens.js";
import { inIphoneApp, onIphoneViewed, openIphoneViewer } from "../state/in-app.js";

const MARKDOWN = /\.(md|markdown)$/i;
const SERVED: readonly [RegExp, Mode][] = [[/\.html?$/i, "page"], [/\.pdf$/i, "pdf"], [/\.(mp4|webm|mov)$/i, "video"], [/\.(mp3|wav)$/i, "audio"]];
/** a document's own words are its Text; anything else's are its Code */
const DOCUMENT = /\.(md|markdown|txt|csv|tsv|log)$/i;
const LABEL: Readonly<Record<Mode, string>> = { rendered: t.modePreview, source: t.modeCode, changes: t.modeChanges, page: t.modePreview, image: "", pdf: "", video: "", audio: "" };

/**
 * One item, opened from a chip or a thumbnail: markdown Preview / Text / Changes; a page as its Preview (on its own preview
 * server, in a frame that may run scripts and nothing else; in the desktop app a real view, in the outputs' own partition and held to that
 * server: OutputView) / Code / Changes; a pdf in the browser's viewer and video or audio,
 * from the same kind of server; an image fitted to the width (a click shows it at 100%), an image a tool returned included
 * (`log:<work>/<seq>/<n>`); code and other text as its Changes when the run changed it, else its Code or Text.
 */
interface Props {
	/** when Open on a page card last asked for it: loaded anew */
	readonly anew?: number | undefined;
	readonly state: State;
	readonly wkey: string | null;
	readonly root: string | null;
	readonly path: string;
	/** the mode chosen in its tab, or null */
	readonly chosen: Mode | null;
	readonly onMode: (mode: Mode) => void;
	readonly onShow: () => void;
	/** in the Files tab: the path, and the tree's key, on the one row with the modes and the keys */
	readonly lead?: ReactNode;
	readonly tail?: ReactNode;
}

export function Open({ anew, state, wkey, root, path, chosen, onMode, onShow, lead, tail }: Props): ReactNode {
	const change = changesOf(state, root).find((c) => c.path === path) ?? null;
	const served = SERVED.find(([re]) => re.test(path))?.[1];
	const modes: Mode[] = path.startsWith("log:") || IMAGE.test(path) ? ["image"] : MARKDOWN.test(path) ? ["rendered", "source"] : served === "page" ? ["page", "source"] : served !== undefined ? [served] : ["source"];
	if (change !== null && ["rendered", "source", "page"].includes(modes[0]!)) modes.push("changes");
	const mode: Mode = chosen !== null && modes.includes(chosen) ? chosen : modes[0] === "source" && change !== null ? "changes" : modes[0]!;
	const [file, setFile] = useState<{ readonly reply: FileReply | null; readonly why: string | null }>({ reply: null, why: null });
	const [actual, setActual] = useState(false);
	const [unopened, setUnopened] = useState<string | null>(null); // why Open in opened nothing, a line under the header
	useEffect(() => setUnopened(null), [path]);
	// what is shown is the file as read when its tab last came to the front, and again when the model writes it; a picture of the
	// folder is read the same way, so one that is gone says so
	const writes = writesOf(state, root, path);
	const picture = mode === "image" && !path.startsWith("log:");
	const reads = modes.includes("source") || picture;
	// in Kiso for iPhone a page, a PDF or a video opens in the app's own viewer, never on this page or at the computer's address
	const viewer = inIphoneApp() && served !== undefined && served !== "audio" && mode !== "source" && mode !== "changes";
	const preview = usePreview(wkey, path, !viewer && served !== undefined && mode !== "source" && mode !== "changes");
	const logged = useImageSrc(path.startsWith("log:") ? path : "");
	const src = picture ? (file.reply?.dataUrl ?? null) : logged;
	useEffect(() => {
		if (!reads) return;
		let alive = true;
		void fetchFile(wkey, path).then(
			(reply) => alive && setFile({ reply, why: null }),
			(error) => alive && setFile({ reply: null, why: error instanceof Refused ? error.message : "unreadable" }),
		);
		return () => {
			alive = false;
		};
	}, [wkey, path, reads, writes]);
	const r = file.reply;
	const show = IMAGE.test(path) || path.startsWith("log:") ? t.show.picture : t.show.path;
	const switches =
		modes.length > 1
			? modes.map((m) => (
					<button key={m} className={m === mode ? "on" : ""} onClick={() => onMode(m)} data-mode={m}>
						{m === "source" && DOCUMENT.test(path) ? t.modeText : LABEL[m]}
					</button>
				))
			: null;
	const row =
		lead === undefined ? null : (
			<div className="fvh">
				{lead}
				{switches === null ? null : <span className="modes">{switches}</span>}
				{file.why === null ? (
					<>
						<button className="sbtn" title={`${t.show.model}\n${show}`} aria-label={t.show.model} onClick={onShow} data-act="show-model">
							<I.eye />
						</button>
						<OpenIn small path={path} root={root} wkey={wkey} onWhy={setUnopened} />
					</>
				) : null}
				{tail}
			</div>
		);
	return (
		<div data-panel-body="open" data-path={path} data-mode={mode} className={served !== undefined && mode !== "source" && mode !== "changes" ? (mode === "page" && hasSiteView() ? "served site" : "served") : ""}>
			{row ?? (
				<div className="modes">
					{switches}
					{file.why === null ? (
						<span className="mode-acts">
							<button className="pill show" title={show} onClick={onShow} data-act="show-model">
								<I.eye />
								{t.show.model}
							</button>
							<OpenIn path={path} root={root} wkey={wkey} onWhy={setUnopened} />
						</span>
					) : null}
				</div>
			)}
			{unopened !== null ? <div className="pnote warn" data-kind="open-in-refused">{fmt(t.openIn.refused, { why: unopened })}</div> : null}
			{file.why !== null ? <div className="empty">{fmt(t.refused, { why: file.why })}</div> : null}
			{anew !== undefined && mode === "page" ? <div className="pnote anew" data-kind="anew">{t.fileAnew}</div> : null}
			{preview.why !== null ? <div className="empty">{fmt(t.previewFailed, { why: preview.why })}</div> : null}
			{viewer ? <InViewer wkey={wkey} path={path} modes={modes.map((m) => [m, LABEL[m] || t.modePreview] as const)} onMode={onMode} /> : null}
			{mode === "changes" && change !== null ? <ChangeView c={change} /> : null}
			{mode === "rendered" && r?.text !== undefined ? (
				<div className="ans mdprev">
					<Markdown text={r.text} />
				</div>
			) : null}
			{mode === "source" && r?.text !== undefined ? <pre className="log txt">{coloured(path, r.text)}</pre> : null}
			{mode === "image" && src !== null ? <img className={`imgprev${actual ? " actual" : ""}`} src={src} alt={path} onClick={() => setActual(!actual)} /> : null}
			{/* scripts may run, in an opaque origin: no same-origin, forms, popups or top navigation */}
			{mode === "page" && preview.url !== null && hasSiteView() ? <OutputView url={preview.url} wkey={wkey} writes={writes + (anew ?? 0)} /> : null}
			{/* a pdf has no frame sandbox, which Chromium's viewer refuses (finding W3): the preview server's own CSP sandbox keeps it in an opaque
			    origin, and serves a .pdf as a pdf only (nosniff), so a page named .pdf runs nothing (preview.ts) */}
			{(mode === "pdf" || (mode === "page" && !hasSiteView())) && preview.url !== null ? <iframe key={writes + (anew ?? 0)} className="pageview" title={path} src={preview.url} {...(mode === "pdf" ? {} : { sandbox: "allow-scripts" })} referrerPolicy="no-referrer" data-frame={preview.url} /> : null}
			{mode === "video" && preview.url !== null ? <video className="mediaview" src={preview.url} controls /> : null}
			{mode === "audio" && preview.url !== null ? <audio className="mediaview" src={preview.url} controls /> : null}
			{r?.kind === "binary" && reads ? <div className="empty">{t.binaryFile.replace("{size}", `${r.size} B`)}</div> : null}
			{r?.kind === "toolarge" && reads ? <div className="empty">{t.tooLarge.replace("{size}", `${r.size} B`)}</div> : null}
			{r?.truncated === true && mode === "source" ? <div className="pnote">{t.cutText}</div> : null}
		</div>
	);
}

/** In Kiso for iPhone: the item opens in the app's viewer at once, and again on Open; Code or Changes there come back to this panel. */
function InViewer({ wkey, path, modes, onMode }: { readonly wkey: string | null; readonly path: string; readonly modes: readonly (readonly [string, string])[]; readonly onMode: (m: Mode) => void }): ReactNode {
	const [why, setWhy] = useState<string | null>(null);
	const open = (): void => void openIphoneViewer(wkey, path, modes).then(setWhy);
	// "again": its ticket ended (a restart, ten minutes unused), so a fresh one
	useEffect(() => (open(), onIphoneViewed((m) => (m === "again" ? open() : onMode(m as Mode)))), [path]);
	return (
		<div className="pnote" data-kind="in-viewer">
			{why === null ? fmt(t.side.viewer, { name: path.split("/").pop() ?? path }) : fmt(t.previewFailed, { why })}{" "}
			<button className="btn" onClick={open} data-act="open-viewer">{t.side.viewerOpen}</button>
		</div>
	);
}

/** A page the model made, in the desktop app's own view over this hole; loaded again when the model writes it, as the frame is. */
function OutputView({ url, wkey, writes }: { readonly url: string; readonly wkey: string | null; readonly writes: number }): ReactNode {
	const hole = useRef<HTMLDivElement>(null);
	const view = useSiteView(url, hole, wkey ?? "");
	const first = useRef(writes);
	useEffect(() => void (writes !== first.current && view.go("reload")), [writes]);
	return (
		<>
			{view.failed !== null ? <div className="pnote warn">{view.failed}</div> : null}
			<div ref={hole} className="siteview" data-siteview={view.at} />
		</>
	);
}
