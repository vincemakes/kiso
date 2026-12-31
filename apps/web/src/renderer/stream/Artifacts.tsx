import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from "react";
import type { ArtifactRef } from "../../shared/frames.js";
import { clock, fmt, t } from "../i18n/index.js";
import { isPhone, onPhone } from "../state/phone.js";
import { inIphoneApp, openIphoneViewer } from "../state/in-app.js";
import { useOpenArtifact } from "./Lightbox.js";
import { fetchFile } from "../state/api.js";
import type { Step } from "../state/model.js";
import { FileIcon, KeyContext } from "./links.js";

/**
 * What a step made, drawn: a picture's small thumbnail at the right of its row, the newest three of a group on its line,
 * an image opened in place at column width, and a finished file where the model named it (Placed). A click opens the item the one way (`useOpenArtifact`): an image in the lightbox, the rest in the Open panel.
 */

/** Whether the stream is pinned to the bottom (the person follows the newest): an image opens by itself only then. */
export const PinnedContext = createContext<() => boolean>(() => true);
/** The finished files a run's words name first, by the text that names them (rail/derive.ts placedIn). */
export const PlacedContext = createContext<ReadonlyMap<string, readonly ArtifactRef[]>>(new Map());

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
		return () => void (alive = false);
	}, [focus, key]);
	return src;
}

/** The address of `path` on its own preview server (main/preview.ts), closed again with the view. */
export function usePreview(wkey: string | null, path: string, on: boolean, thumb = false): { readonly url: string | null; readonly why: string | null } {
	const [got, setGot] = useState<{ readonly url: string | null; readonly why: string | null }>({ url: null, why: null });
	useEffect(() => {
		if (!on) return;
		let url: string | null = null;
		let gone = false;
		const post = (door: string, body: unknown): Promise<Response> => fetch(`${door}${wkey === null ? "" : `?key=${encodeURIComponent(wkey)}`}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
		void post("/desk/preview", { path, thumb })
			.then(async (r) => ((await r.json()) as { url?: string; message?: string }))
			.then((r) => (r.url === undefined ? setGot({ url: null, why: r.message ?? "refused" }) : gone ? void post("/desk/preview-close", { url: r.url }) : setGot({ url: (url = r.url), why: null })), () => setGot({ url: null, why: "unreachable" }));
		return () => {
			gone = true;
			setGot({ url: null, why: null }); // a closed address is never used again
			if (url !== null) void post("/desk/preview-close", { url });
		};
	}, [wkey, path, on, thumb]);
	return got;
}

/** Whether a picture is blank (a page not drawn yet) as its thumbnail shows it: cropped and drawn as the thumbnail is, at twice its size,
 *  with fewer than six points a person can tell from the corner's colour. Asked once per picture; where it cannot be told, it is not blank. */
const BLANK = new Map<string, Promise<boolean>>();
const blank = (src: string): Promise<boolean> =>
	new Promise((done) => {
		const img = Object.assign(new Image(), { onerror: () => done(false) });
		img.onload = () => {
			try {
				const c = Object.assign(document.createElement("canvas"), { width: 132, height: 84 }), s = Math.max(132 / img.naturalWidth, 84 / img.naturalHeight);
				const g = c.getContext("2d", { willReadFrequently: true })!;
				g.imageSmoothingQuality = "high";
				g.drawImage(img, (img.naturalWidth - 132 / s) / 2, (img.naturalHeight - 84 / s) / 2, 132 / s, 84 / s, 0, 0, 132, 84);
				const d = g.getImageData(0, 0, 132, 84).data, lum = (i: number): number => 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
				let seen = 0;
				for (let i = 4; i < d.length; i += 4) if (Math.abs(lum(i) - lum(0)) > 40 && ++seen > 5) return done(false);
				done(true);
			} catch {
				done(false);
			}
		};
		img.src = src;
	});

/** The blank ones among the newest pictures, asked from the newest back until `max` are not blank: older ones are neither loaded nor judged. */
function useBlanks(focuses: readonly string[], max: number): ReadonlySet<string> {
	const key = useContext(KeyContext);
	const [blanks, setBlanks] = useState<ReadonlySet<string>>(new Set());
	const sig = focuses.join("\n");
	useEffect(() => {
		let alive = true;
		const ask = (f: string): Promise<boolean> => BLANK.get(`${key}\n${f}`) ?? (BLANK.set(`${key}\n${f}`, srcOf(key, f).then((s) => s !== null && blank(s), () => false)), ask(f));
		void (async (found: Set<string>) => {
			for (let i = focuses.length - 1, kept = 0; i >= 0 && kept < max; i--) (await ask(focuses[i]!)) ? found.add(focuses[i]!) : kept++;
			if (alive) setBlanks(found);
		})(new Set());
		return () => void (alive = false);
	}, [sig, key, max]);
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

/** A file's name where it is shown: a page's <title> (read as text, never run: no live frame of it), else its file name; null once it cannot be read. */
function useTitle(path: string): string | null {
	const key = useContext(KeyContext);
	const [title, setTitle] = useState("");
	useEffect(() => {
		void fetchFile(key, path).then((r) => setTitle(titleIn(r.text)), () => setTitle("\0"));
	}, [path, key]);
	return title === "\0" ? null : title || (path.split("/").pop() ?? path);
}

/** A picture, small; `big`: where the model named it (Placed). */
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
			<Picture focus={focus} className={big ? "pl-img" : "tn-img"} />
		</span>
	);
}

/** The newest three pictures a step or a group made (one on a phone), older ones behind +N at their left. Only pictures get a thumbnail: a file's tile showed
 *  its type's icon and nothing of the file (owner, 2026-11-02). On a group's line (`line`) a blank one among the newest takes no place and is not counted. */
export function Thumbs({ items: all, line = false }: { readonly items: readonly ArtifactRef[]; readonly line?: boolean }): ReactNode {
	const max = useSyncExternalStore(onPhone, isPhone) ? 1 : 3;
	const pictures = all.filter((a) => a.kind === "image");
	const blanks = useBlanks(line ? pictures.map(focusOf) : [], max);
	const items = pictures.filter((a) => !blanks.has(focusOf(a)));
	if (items.length === 0) return null;
	return (
		<span className="tns">
			{items.length > max ? (
				<span className="tn-more" role="button" tabIndex={0} aria-label={fmt(t.earlierPictures, { n: items.length - max })} data-act="more" onKeyDown={(e) => e.key === "Enter" && e.currentTarget.click()}>
					+{items.length - max}
				</span>
			) : null}
			{items.slice(-max).map((a) => (
				<Thumb key={a.id} a={a} />
			))}
		</span>
	);
}

/** Finished files where the model's words named them, never the full width: a picture or a video at a fixed height (a portrait one narrower
 *  by its own ratio), a sound in a small player, anything else a small card of its name; a video plays only when pressed. A click opens
 *  it the one way; a file since deleted says so. A video or a sound holds a preview address and a player only near the view (a screen's height around), or once pressed. */
export function Placed({ files }: { readonly files: readonly ArtifactRef[] }): ReactNode {
	const [near, setNear] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => ((o) => (o.observe(ref.current!), () => o.disconnect()))(new IntersectionObserver(([e]) => setNear(e!.isIntersecting), { rootMargin: "100% 0px" })), []);
	return (
		<div className="placed" data-kind="placed" ref={ref} onLoadCapture={tall} onLoadedMetadataCapture={tall}>
			{files.map((a) => (a.kind === "image" ? <Thumb key={a.id} a={a} big /> : a.kind === "media" ? <Media key={a.id} focus={focusOf(a)} near={near} /> : <Card key={a.id} a={a} />))}
		</div>
	);
}

/** A portrait picture or video is marked, once its size is known, to keep the height and take its own width. */
const tall = (e: SyntheticEvent): void => {
	const m = e.target as HTMLImageElement & HTMLVideoElement;
	m.dataset["tall"] = String(m.tagName === "VIDEO" ? m.videoHeight > m.videoWidth : m.naturalHeight > m.naturalWidth);
};

const PLAY = <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="rgba(17,17,19,.6)" /><path d="M9.5 7.5 17 12l-7.5 4.5z" fill="#fff" /></svg>;

/** A video shows its frame, one play mark and its length until it is pressed; then it plays in place with the browser's controls. */
function Media({ focus, near }: { readonly focus: string; readonly near: boolean }): ReactNode {
	const [gone, setGone] = useState(false);
	const [on, setOn] = useState(false);
	const key = useContext(KeyContext), viewer = inIphoneApp() && !/\.(mp3|wav|m4a|ogg|flac)$/i.test(focus);
	const got = usePreview(key, focus, !viewer && (near || on)), { why } = got, url = near || on ? got.url : null;
	const [length, setLength] = useState("");
	// in Kiso for iPhone a video plays in the app's own viewer
	if (viewer) return <button className="pl-vid" data-placed={focus} data-act="play" aria-label={fmt(t.playVideo, { name: focus.split("/").pop() ?? focus })} onClick={() => void openIphoneViewer(key, focus, [["video", t.modePreview]])}><span className="pl-video" /><span className="pl-play">{PLAY}</span></button>;
	if (gone || why !== null) return <span className="pl-media gone" data-placed={focus}>{t.imageGone}</span>;
	if (/\.(mp3|wav|m4a|ogg|flac)$/i.test(focus)) return url === null ? <span className="pl-audio" /> : <audio className="pl-audio" data-placed={focus} src={url} controls preload="metadata" onError={() => setGone(true)} />;
	return (
		<span className="pl-vid" data-placed={focus}>
			{url === null ? <span className="pl-video" /> : <video className="pl-video" src={`${url}#t=0.001`} controls={on} preload="metadata" onError={() => setGone(true)} onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setLength(clock(e.currentTarget.duration * 1000))} />}
			{on || url === null ? null : (
				<button className="pl-play" data-act="play" aria-label={fmt(t.playVideo, { name: focus.split("/").pop() ?? focus })} onClick={(e) => { const v = e.currentTarget.previousElementSibling as HTMLVideoElement; setOn(true); v.controls = true; void v.play(); v.focus(); }}>
					{PLAY}
					{length === "" ? null : <span>{length}</span>}
				</button>
			)}
		</span>
	);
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
