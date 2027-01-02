import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { useOpenTab } from "../panels/context.js";
import { looksOf, warned, type Look, type Problems } from "../state/looks.js";
import type { Item } from "../state/model.js";
import { previewUrl } from "../state/panels.js";
import { hasSiteView, siteUrl } from "../state/siteview.js";
import type { What } from "../state/sides.js";
import { focusOf, Picture } from "./Artifacts.js";
import { Chevron, I } from "./Icons.js";
import { useOpenArtifact } from "./Lightbox.js";
import { KeyContext, WorkContext } from "./links.js";
import { useApps, workOf } from "../state/computer.js";
import { AppIcon } from "./AppAsk.js";

const KINDS = ["errors", "failed", "refused"] as const;
const FOLDED = 3;

/** "2 console errors · 1 failed request", or nothing. */
const told = (bad: Problems): string => KINDS.filter((k) => bad[k].length > 0).map((k) => fmt(t.pageBad[k][bad[k].length === 1 ? 0 : 1], { n: bad[k].length })).join(" · ");

/** What the person's own tab opens for this look, or why it cannot: asked when Open is pressed, since a server ends and a file goes. */
async function openable({ file, url }: Look, wkey: string | null): Promise<What | string> {
	const ask = async (door: string, body: unknown): Promise<{ readonly found?: readonly string[]; readonly answers?: boolean; readonly message?: string }> =>
		(await fetch(`${door}${wkey === null ? "" : `?key=${encodeURIComponent(wkey)}`}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
	const anew = Date.now();
	if (file !== undefined) {
		const { found, message } = await ask("/desk/exists", { paths: [file] });
		return found?.includes(file) === true ? { kind: "file", path: file, mode: "page", anew } : (message ?? fmt(t.pageGone, { file }));
	}
	if (url.includes("[hidden]")) return t.pageHidden;
	const own = hasSiteView() ? siteUrl(url) : previewUrl(url, location.port);
	if (own === null) return t.pageNotHere;
	const { answers, message } = await ask("/desk/preview", { served: own, any: true });
	return answers === true ? { kind: "page", url: own, anew } : (message ?? t.pageEnded);
}

/**
 * What the model's browser saw in one group of steps, after that group: the last pictures small, the last page's name, and what was
 * still wrong at the last look. Unfolded, one picture at a time, with what was wrong when it was taken. Open loads the same page in
 * the person's own tab: nothing here opens by itself.
 */
export function PageCard({ items, all, live }: { readonly items: readonly Item[]; readonly all: readonly Item[]; readonly live: boolean }): ReactNode {
	const looks = looksOf(items);
	const [open, setOpen] = useState(false);
	/** the look the person chose; without one, the newest */
	const [chosen, setChosen] = useState<string | null>(null);
	const [why, setWhy] = useState<string | null>(null);
	const openTab = useOpenTab();
	const lightbox = useOpenArtifact();
	const wkey = useContext(KeyContext);
	const session = useContext(WorkContext), apps = useApps(session);
	const alive = useRef(true);
	useEffect(() => ((alive.current = true), () => void (alive.current = false)), []);
	const at = open ? looks.findIndex((l) => l.id === chosen) : -1;
	const n = at < 0 ? looks.length - 1 : at;
	const look = looks[n];
	if (look === undefined) return null;
	const show = (l: Look): void => (setChosen(l.id), setWhy(null), setOpen(true));
	const press = async (): Promise<void> => {
		setWhy(null);
		const got = await openable(look, wkey).catch(() => t.pageUnasked);
		// the person went to another conversation meanwhile: no tab of this one comes up
		if (alive.current) typeof got === "string" ? setWhy(got) : openTab(got);
	};
	const small = (l: Look): ReactNode => (
		<button key={l.id} className={`tn${open && l === look ? " on" : ""}`} onClick={() => show(l)} aria-label={fmt(t.pageWide, { n: l.width })} data-look={l.id}>
			{l.picture === undefined ? <I.globe /> : <Picture focus={focusOf(l.picture)} className="tn-img" />}
		</button>
	);
	const bad = told(open ? { errors: [], failed: [], refused: [] } : warned(all, looks));
	const wide = fmt(t.pageWide, { n: look.width });
	const { picture } = look;
	// an app's page (main/looks.ts): its copy's name where the address is, the app where the width is, and Show brings its window up
	const page = look.url.startsWith("computer:") ? look.url.slice(9) : undefined;
	const address = page !== undefined ? (look.file?.split("/").at(-1) ?? "") : (look.file ?? look.url.replace(/^http:\/\//, ""));
	const app = [...(apps?.named ?? [])].reverse().find((n) => n.app === look.title);
	const showApp = (): void => void window.kisoBrowser?.call({ op: "computer-show", work: workOf(session) ?? "", page }).catch(() => undefined);
	return (
		<div className={`card pgcard${open ? " open" : ""}`} data-kind="page-card" data-open={open}>
			<div className="pg-row">
				{open ? null : (
					<span className="tns">
						{looks.length > FOLDED ? <span className="tn-more">+{looks.length - FOLDED}</span> : null}
						{looks.slice(-FOLDED).map(small)}
					</span>
				)}
				<span className="pg-text">
					<span className="pg-name">
						{live ? <i className={`dot${page !== undefined && apps?.held[page] === "human" ? " human" : ""}`} /> : null}
						{page === undefined ? <b>{look.title || address}</b> : <b className="cu-appname">{app === undefined ? null : <AppIcon apps={apps} app={app} />}<span>{address || look.title}</span></b>}
						{bad === "" ? null : <span className="pg-bad" data-field="bad"><I.warn /><span>{bad}</span></span>}
					</span>
					<span className="pg-at">
						{page === undefined ? <><code>{address}</code><span>{wide}</span></> : address === "" ? null : <span>{look.title}</span>}
					</span>
				</span>
				{page !== undefined ? <button className="pill plain" title={t.app.showTip} onClick={showApp} data-act="app-show">{t.app.show}</button> : <button className="pill plain" title={t.pageOpenTip} onClick={() => void press()} data-act="page-open">{t.pageOpen}</button>}
				<button className="pg-fold" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? t.pageFold : t.pageUnfold} data-act="page-fold"><Chevron /></button>
			</div>
			{why === null ? null : <div className="pg-no" data-field="why" role="status">{why}</div>}
			{open ? (
				<>
					<div className="pg-view">
						{picture === undefined ? <span className="pg-none">{t.pageNoPicture}</span> : <span className="pg-pic" role="button" tabIndex={0} onClick={() => lightbox(picture)} onKeyDown={(e) => e.key === "Enter" && lightbox(picture)}><Picture focus={focusOf(picture)} className={look.width < 700 ? "tall" : "wide"} /></span>}
						{looks.length > 1 ? (
							<>
								<button className="pg-go prev" disabled={n === 0} onClick={() => show(looks[n - 1]!)} aria-label={t.pagePrev} data-act="page-prev"><I.back /></button>
								<button className="pg-go next" disabled={n === looks.length - 1} onClick={() => show(looks[n + 1]!)} aria-label={t.pageNext} data-act="page-next"><I.forward /></button>
							</>
						) : null}
					</div>
					{looks.length > 1 ? (
						<div className="pg-strip">
							<span className="tns">{looks.map(small)}</span>
							<span data-field="which">{fmt(t.pageOf, { at: n + 1, all: looks.length, wide })}</span>
						</div>
					) : null}
					{told(look) === "" ? null : (
						<div className="pg-list" data-field="problems">
							{KINDS.filter((k) => look[k].length > 0).map((k) => [<h5 key={k}>{t.pageBadTitle[k]}</h5>, ...look[k].map((l, i) => <div key={`${k}${i}`}>{l}</div>)])}
						</div>
					)}
				</>
			) : null}
		</div>
	);
}
