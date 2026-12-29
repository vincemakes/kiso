import { createContext, useContext, useEffect, useState, type ReactNode, type SyntheticEvent } from "react";
import type { ArtifactRef } from "../../shared/frames.js";
import { t } from "../i18n/index.js";
import { useOpenArtifact } from "./Lightbox.js";
import { fetchFile } from "../state/api.js";
import type { Step } from "../state/model.js";
import { FileIcon, KeyContext } from "./links.js";
import { usePreview } from "../panels/Open.js";

/**
 * What a step made, drawn: a small thumbnail at the right of its row (an image scaled; a page as a static placeholder, its icon and
 * <title>, never a live frame, so no script of it runs; anything else its type's tile), the newest three of a group on its line,
 * an image opened in place at column width, and a finished file where the model named it (Placed). A click opens the item the one way (`useOpenArtifact`): an image in the lightbox, the rest in the Open panel.
 */

/** Whether the stream is pinned to the bottom (the person follows the newest): an image opens by itself only then. */
export const PinnedContext = createContext<() => boolean>(() => true);

export const artifactsOf = (step: Step): readonly ArtifactRef[] => {
	const all = step.output?.artifacts ?? [];
	for (const a of all) if (a.name !== undefined) NAMES.set(focusOf(a), a.name);
	// what the model's browser saw is in its card (PageCard.tsx): it made nothing for the person
	return step.output?.look === undefined ? all : [];
};

/** The Open panel's name for an artifact: a file's path, or `log:<work>/<seq>/<n>` for an image block of a result. */
export const focusOf = (a: ArtifactRef): string => (a.uri.startsWith("file:") ? a.uri.slice(5) : `log:${a.workId}/${a.uri.slice(4)}`);

/** What a focus is called where it is listed: a file's name; a picture of the log by the name the host gave it (the kept file's
 *  name, or the tool and the result), read as its step is drawn; the generic words only for a log older than names. */
const NAMES = new Map<string, string>();
export const nameOf = (focus: string): string => (focus.startsWith("log:") ? (NAMES.get(focus) ?? t.imageResult) : (focus.split("/").pop() ?? focus));

/** Where an image's bytes are: the log route for a block, the file door (a data URL) for a file; "" where the file cannot be read. */
const srcOf = (key: string | null, focus: string): Promise<string | null> =>
	focus.startsWith("log:") ? Promise.resolve(`/desk/image/${focus.slice(4)}${key === null ? "" : `?key=${encodeURIComponent(key)}`}`) : fetchFile(key, focus).then((r) => (r.kind === "image" ? (r.dataUrl ?? null) : null));

export function useImageSrc(focus: string): string | null {
	const key = useContext(KeyContext);
	const [src, setSrc] = useState<string | null>(null);
	useEffect(() => {
		if (focus === "") return setSrc(null);
		let alive = true;
		void srcOf(key, focus).then((s) => alive && setSrc(s), () => alive && setSrc(""));
		return () => {
			alive = false;
		};
	}, [focus, key]);
	return src;
}

/** Whether a picture is blank (a page not drawn yet): one colour, or very nearly, drawn small with a careful downscale, so a little text on
 *  white still counts. Asked once per picture; where it cannot be told, it is not blank. */
const BLANK = new Map<string, Promise<boolean>>();
const blank = (src: string): Promise<boolean> =>
	new Promise((done) => {
		const img = new Image();
		img.onerror = () => done(false);
		img.onload = () => {
			try {
				const c = Object.assign(document.createElement("canvas"), { width: 160, height: Math.max(1, Math.round((160 * img.naturalHeight) / Math.max(1, img.naturalWidth))) });
				const g = c.getContext("2d", { willReadFrequently: true })!;
				g.imageSmoothingQuality = "high";
				g.drawImage(img, 0, 0, c.width, c.height);
				const d = g.getImageData(0, 0, c.width, c.height).data;
				for (let i = 4; i < d.length; i += 4) if (Math.abs(d[i]! - d[0]!) + Math.abs(d[i + 1]! - d[1]!) + Math.abs(d[i + 2]! - d[2]!) > 12) return done(false);
				done(true);
			} catch {
				done(false);
			}
		};
		img.src = src;
	});

function useBlanks(focuses: readonly string[]): ReadonlySet<string> {
	const key = useContext(KeyContext);
	const [blanks, setBlanks] = useState<ReadonlySet<string>>(new Set());
	const sig = focuses.join("\n");
	useEffect(() => {
		let alive = true;
		const ask = (f: string): Promise<boolean> => BLANK.get(`${key}\n${f}`) ?? (BLANK.set(`${key}\n${f}`, srcOf(key, f).then((s) => s !== null && blank(s), () => false)), ask(f));
		void Promise.all(focuses.map(ask)).then((b) => alive && setBlanks(new Set(focuses.filter((_, i) => b[i]))));
		return () => {
			alive = false;
		};
	}, [sig, key]);
	return blanks;
}

/** An image, or "no longer available" where it fails (a file since deleted, an address that is gone). */
export function Picture({ focus, className }: { readonly focus: string; readonly className: string }): ReactNode {
	const src = useImageSrc(focus);
	const [gone, setGone] = useState(false);
	if (gone || src === "") return <span className={`${className} gone`}>{t.imageGone}</span>;
	return src === null ? <span className={className} /> : <img className={className} src={src} alt="" onError={() => setGone(true)} />;
}

/** A page's <title>, as text: read from the file, never run. */
export const titleIn = (html: string | undefined): string => {
	const found = /<title[^>]*>([^<]*)<\/title>/i.exec(html ?? "")?.[1] ?? "";
	return new DOMParser().parseFromString(found, "text/html").body.textContent?.trim() ?? "";
};

/** A file's name where it is shown: a page's <title> (read as text, never run), else its file name; null once it cannot be read (deleted). */
function useTitle(path: string): string | null {
	const key = useContext(KeyContext);
	const [title, setTitle] = useState("");
	useEffect(() => {
		void fetchFile(key, path).then((r) => setTitle(titleIn(r.text)), () => setTitle("\0"));
	}, [path, key]);
	return title === "\0" ? null : title || (path.split("/").pop() ?? path);
}

/** A page's placeholder: its icon and its <title>. */
function PagePlaceholder({ path }: { readonly path: string }): ReactNode {
	return (
		<span className="tpage">
			<FileIcon path={path} />
			<span>{useTitle(path) ?? path.split("/").pop()}</span>
		</span>
	);
}

export function Thumb({ a, big = false }: { readonly a: ArtifactRef; readonly big?: boolean }): ReactNode {
	const open = useOpenArtifact();
	const focus = focusOf(a);
	return (
		<span
			role="button"
			tabIndex={0}
			className={big ? "pl-pic" : "tn"}
			{...(big ? { "data-placed": focus } : { "data-thumb": a.kind })}
			data-artifact={focus}
			title={focus.startsWith("log:") ? nameOf(focus) : focus}
			onClick={(e) => {
				e.stopPropagation();
				open(a);
			}}
		>
			{a.kind === "image" ? <Picture focus={focus} className={big ? "pl-img" : "tn-img"} /> : a.kind === "page" ? <PagePlaceholder path={focus} /> : <FileIcon path={focus} />}
		</span>
	);
}

/** The newest `max` pictures a step or a group made, older ones behind +N at their left. Only pictures get a thumbnail: a file's tile showed
 *  its type's icon and nothing of the file (owner, 2026-11-02). On a group's line (`line`) a blank picture takes no place and is not counted. */
export function Thumbs({ items: all, max = 3, line = false }: { readonly items: readonly ArtifactRef[]; readonly max?: number; readonly line?: boolean }): ReactNode {
	const pictures = all.filter((a) => a.kind === "image");
	const blanks = useBlanks(line ? pictures.map(focusOf) : []);
	const items = pictures.filter((a) => !blanks.has(focusOf(a)));
	if (items.length === 0) return null;
	return (
		<span className="tns">
			{items.length > max ? <span className="tn-more" data-act="more">+{items.length - max}</span> : null}
			{items.slice(-max).map((a) => (
				<Thumb key={a.id} a={a} />
			))}
		</span>
	);
}

/** Finished files where the model's words named them, never the full width: a picture or a video at a fixed height (a portrait one narrower
 *  by its own ratio), a sound in a small player, anything else a small card of its name; a video plays only when pressed. A click opens
 *  it the one way; a file since deleted says so. */
export function Placed({ files }: { readonly files: readonly ArtifactRef[] }): ReactNode {
	return (
		<div className="placed" data-kind="placed" onLoadCapture={tall} onLoadedMetadataCapture={tall}>
			{files.map((a) => (a.kind === "image" ? <Thumb key={a.id} a={a} big /> : a.kind === "media" ? <Media key={a.id} focus={focusOf(a)} /> : <Card key={a.id} a={a} />))}
		</div>
	);
}

/** A portrait picture or video is marked, once its size is known, to keep the height and take its own width. */
const tall = (e: SyntheticEvent): void => {
	const m = e.target as HTMLImageElement & HTMLVideoElement;
	m.dataset["tall"] = String(m.tagName === "VIDEO" ? m.videoHeight > m.videoWidth : m.naturalHeight > m.naturalWidth);
};

function Media({ focus }: { readonly focus: string }): ReactNode {
	const { url, why } = usePreview(useContext(KeyContext), focus, true);
	const [gone, setGone] = useState(false);
	if (gone || why !== null) return <span className="pl-media gone" data-placed={focus}>{t.imageGone}</span>;
	const Tag = /\.(mp3|wav)$/i.test(focus) ? "audio" : "video";
	return url === null ? <span className={`pl-${Tag}`} /> : <Tag className={`pl-${Tag}`} data-placed={focus} src={url} controls preload="metadata" onError={() => setGone(true)} />;
}

function Card({ a }: { readonly a: ArtifactRef }): ReactNode {
	const open = useOpenArtifact();
	const focus = focusOf(a);
	const title = useTitle(focus);
	return (
		<button className={`pl-card${title === null ? " gone" : ""}`} data-placed={focus} title={focus} disabled={title === null} onClick={() => open(a)}>
			<FileIcon path={focus} />
			<span>
				<b>{title ?? t.imageGone}</b>
				<small>{focus}</small>
			</span>
		</button>
	);
}

/** A step's images, opened in place at column width; a click opens one in the lightbox. */
export function InPlace({ step }: { readonly step: Step }): ReactNode {
	const open = useOpenArtifact();
	return (
		<div className="inplace" data-kind="inplace">
			{artifactsOf(step)
				.filter((a) => a.kind === "image")
				.map((a) => (
					<span key={a.id} role="button" tabIndex={0} onClick={() => open(a)}>
						<Picture focus={focusOf(a)} className="ip-img" />
					</span>
				))}
		</div>
	);
}
