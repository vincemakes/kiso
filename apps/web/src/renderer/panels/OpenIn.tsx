import type { ReactNode } from "react";
import { t } from "../i18n/index.js";
import { openOutput } from "../state/desk.js";
import { useImageSrc } from "../stream/Artifacts.js";
import { I } from "../stream/Icons.js";
import { Menu, Row } from "../stream/Menu.js";
import { here } from "./Preview.js";

/** what the default app may open, as the host judges it (main/output-doors.ts): a page, a picture, a document, a table, slides, media */
export const OPENABLE = /\.(html?|png|jpe?g|gif|webp|svg|pdf|md|csv|tsv|docx|rtf|odt|xlsx|ods|pptx|odp|mp4|webm|mov|m4v|mp3|wav|m4a|ogg|flac)$/i;

/** Hand a file to the browser's own download, as the lightbox's button does. */
export const download = (href: string, name: string): void => {
	const a = Object.assign(document.createElement("a"), { href, download: name });
	a.click();
};

/** Save a copy of a file of the folder: the host's download of it (main/output-doors.ts). */
export const saveHref = (path: string, wkey: string | null): string => `/desk/fs/save?${new URLSearchParams({ path, ...(wkey === null ? {} : { key: wkey }) }).toString()}`;

/**
 * Open in: the item leaves kiso. The default app (a page: the default browser) and Show in Finder act on the Mac's screen, so only a
 * page on this computer has them; Save a copy and Copy path are everywhere. A picture of the log has no file of the folder: it is saved.
 * `onWhy`: why a door opened nothing (the host's words), or null once one did; the panel shows it under its header.
 */
export function OpenIn({ path, root, wkey, onWhy, small }: { readonly path: string; readonly root: string | null; readonly wkey: string | null; readonly onWhy: (why: string | null) => void; readonly small?: boolean }): ReactNode {
	const logged = useImageSrc(path.startsWith("log:") ? path : "");
	const inFolder = !path.startsWith("log:");
	const local = inFolder && here();
	const name = path.split("/").pop() ?? path;
	const door = (d: "open" | "reveal"): void => void openOutput(wkey, path, d).then(() => onWhy(null), (e: Error) => onWhy(e.message));
	const save = inFolder ? saveHref(path, wkey) : logged;
	return (
		<Menu act="open-in" end {...(small === true ? { className: "sbtn", title: t.openIn.label } : {})} label={small === true ? <I.external /> : <>{t.openIn.label}<I.chevron /></>}>
			{(close) => (
				<>
					{local && OPENABLE.test(path) ? <Row icon={<I.external />} name={/\.html?$/i.test(path) ? t.openIn.browser : t.openIn.app} onPick={() => (close(), door("open"))} data-door="open" /> : null}
					{local ? <Row icon={<I.folder />} name={t.envReveal} onPick={() => (close(), door("reveal"))} data-door="reveal" /> : null}
					{save !== null ? <Row icon={<I.download />} name={t.openIn.save} onPick={() => (close(), download(save, path.startsWith("log:") ? "image" : name))} data-door="save" /> : null}
					{inFolder ? <Row icon={<I.copy />} name={t.envCopyPath} onPick={() => (close(), void navigator.clipboard?.writeText(root === null ? path : `${root}/${path}`).catch(() => undefined))} data-door="copy" /> : null}
				</>
			)}
		</Menu>
	);
}
