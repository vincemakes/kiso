import { fmt, t } from "../i18n/index.js";
import { fetchFile } from "../state/api.js";
import type { Attachment } from "../state/view.js";
import { nameOf } from "../stream/Artifacts.js";
import { attach } from "../stream/Composer.js";

/**
 * "Show the model": put what the person is looking at into the composer, for the next message. Nothing is sent. A picture goes
 * as a pasted one does (the same cap, the same warning for a model that cannot read pictures); an SVG is drawn to a PNG first,
 * one still moment of it; any other file goes as its `@path`, and a page as its address.
 */
export async function showModel(what: { readonly path: string } | { readonly url: string }, wkey: string | null): Promise<void> {
	let line: { text: string; attached: Attachment[]; note?: string };
	if ("url" in what) line = { text: what.url, attached: [] };
	else if (!what.path.startsWith("log:") && !/\.(png|jpe?g|gif|webp|svg)$/i.test(what.path)) line = { text: `@${what.path} `, attached: [] };
	else {
		const got = await picture(what.path, wkey).catch(() => fmt(t.show.failed, { name: nameOf(what.path) }));
		line = typeof got === "string" ? { text: "", attached: [], note: got } : { text: "", attached: [got] };
	}
	dispatchEvent(new CustomEvent("kiso:restore", { detail: line }));
	requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("[data-kind=composer] textarea")?.focus());
}

/** The picture's bytes, or why there are none. */
async function picture(path: string, wkey: string | null): Promise<Attachment | string> {
	const failed = fmt(t.show.failed, { name: nameOf(path) });
	const src = path.startsWith("log:") ? `/desk/image/${path.slice(4)}${wkey === null ? "" : `?key=${encodeURIComponent(wkey)}`}` : (await fetchFile(wkey, path)).dataUrl;
	if (src === undefined) return failed;
	let blob = await (await fetch(src)).blob();
	if (blob.type === "image/svg+xml") {
		const png = await still(blob);
		if (png === null) return failed;
		blob = png;
	}
	return attach(new File([blob], nameOf(path), { type: blob.type }));
}

/** An SVG drawn to a PNG, at its own size, 2048 px on the long side at most. */
async function still(svg: Blob): Promise<Blob | null> {
	const url = await new Promise<string>((done) => {
		const reader = new FileReader();
		reader.onload = () => done(String(reader.result));
		reader.readAsDataURL(svg);
	});
	const img = new Image();
	img.src = url;
	await img.decode();
	const [w, h] = [img.naturalWidth || 1024, img.naturalHeight || 1024];
	const scale = Math.min(1, 2048 / Math.max(w, h));
	const canvas = document.createElement("canvas");
	[canvas.width, canvas.height] = [Math.round(w * scale), Math.round(h * scale)];
	canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
	return new Promise((done) => canvas.toBlob(done, "image/png"));
}
