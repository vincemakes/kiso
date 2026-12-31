import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { FileReply } from "../../shared/files.js";
import { fetchFile } from "../state/api.js";
import { Markdown } from "../stream/Answer.js";
import { useImageSrc, usePreview } from "../stream/Artifacts.js";
import { FileIcon } from "../stream/links.js";
import { here } from "./Preview.js";
import { inIphoneApp } from "../state/in-app.js";

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const BINARY = /\.(pdf|mp4|webm|mov|mp3|wav)$/i;

/** True from the first time the element is in view. */
function useInView(): readonly [RefObject<HTMLDivElement | null>, boolean] {
	const ref = useRef<HTMLDivElement>(null);
	const [seen, setSeen] = useState(false);
	useEffect(() => {
		const watch = new IntersectionObserver((all) => all.some((e) => e.isIntersecting) && setSeen(true));
		watch.observe(ref.current!);
		return () => watch.disconnect();
	}, []);
	return [ref, seen];
}

/** A page drawn small: it may not be clicked, focused or heard (its parent is inert), and appears once loaded. */
export function Shot({ url, sandbox }: { readonly url: string; readonly sandbox: string }): ReactNode {
	const [ready, setReady] = useState(false);
	return <iframe className={`shot${ready ? " in" : ""}`} src={url} sandbox={sandbox} allow="autoplay 'none'" tabIndex={-1} title="" referrerPolicy="no-referrer" onLoad={() => setReady(true)} data-preview={url} />;
}

/** A page of the folder, on the thumbnails' preview server: no script runs and nothing is loaded from elsewhere. */
function FilePage({ wkey, path }: { readonly wkey: string | null; readonly path: string }): ReactNode {
	const { url } = usePreview(wkey, path, true, true);
	return url === null ? null : <Shot url={url} sandbox="" />;
}

/**
 * What an output looks like: the picture, the start of a document or of its text, or the page itself. The file's icon stays
 * underneath, so what cannot be drawn shows that. `frame`: a framed page may be drawn here (the Workbench holds only so many);
 * `writes`: the file is read again when this grows.
 */
export function Thumbnail({ path, wkey, writes, frame }: { readonly path: string; readonly wkey: string | null; readonly writes: number; readonly frame: boolean }): ReactNode {
	const [ref, seen] = useInView();
	const logged = path.startsWith("log:");
	const image = logged || IMAGE.test(path);
	const page = /\.html?$/i.test(path);
	const [reply, setReply] = useState<FileReply | null>(null);
	const [gone, setGone] = useState(false);
	const fromLog = useImageSrc(seen && logged ? path : "");
	useEffect(() => {
		if (!seen || logged || BINARY.test(path)) return;
		let alive = true;
		void fetchFile(wkey, path).then((r) => alive && setReply(r), () => alive && setReply(null));
		return () => {
			alive = false;
		};
	}, [seen, path, wkey, writes]);
	const src = logged ? fromLog : reply?.dataUrl;
	const text = image || page ? undefined : reply?.text;
	return (
		<div className="thumb" ref={ref} aria-hidden="true" inert>
			<FileIcon path={logged ? "image.png" : path} />
			{image && src && !gone ? <img src={src} alt="" onError={() => setGone(true)} /> : null}
			{page && frame && reply?.text !== undefined && here() && !inIphoneApp() ? <FilePage key={writes} wkey={wkey} path={path} /> : null}
			{text === undefined ? null : /\.(md|markdown)$/i.test(path) ? (
				<div className="ans tdoc">
					<Markdown text={text.slice(0, 600)} />
				</div>
			) : (
				<pre className="tdoc">{text.slice(0, 600)}</pre>
			)}
		</div>
	);
}
