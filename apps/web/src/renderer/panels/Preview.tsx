import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import type { State, Step } from "../state/model.js";
import { discoverUrls, previewUrl } from "../state/panels.js";
import { hasSiteView, siteUrl, useSiteView } from "../state/siteview.js";
import { isRunning } from "../state/taskname.js";
import { I } from "../stream/Icons.js";

/** The page is open on this computer: previews and local frames work nowhere else. */
export const here = (): boolean => /^(127\.0\.0\.1|localhost)$/.test(location.hostname);

/** A dev server's address, found in the tasks' output (the running ones' first) and the latest run's commands. */
export const foundUrls = (state: State): readonly string[] =>
	discoverUrls([...[...state.tasks].sort((a, b) => Number(isRunning(b)) - Number(isRunning(a))).flatMap((x) => x.tail), ...(state.turns.at(-1)?.items ?? []).filter((i): i is Step => i.kind === "step" && i.name === "shell").flatMap((s) => s.output?.head ?? [])], location.port);

/**
 * A page on this computer, in a sandboxed frame: only http on localhost or 127.0.0.1 (previewUrl), never this app's own host.
 * The frame is another origin, so its history cannot be read or walked from here: there is reload, but no back or forward, and
 * the address is the one opened. `onNav`: an address typed in the bar.
 * In the desktop app the frame is a real browser view instead, which may open any site (SiteView).
 */
export function Preview(props: { readonly url: string; readonly running: boolean; readonly onNav: (url: string) => void; readonly onShow: () => void }): ReactNode {
	return hasSiteView() ? <SiteView {...props} /> : <Frame {...props} />;
}

function Frame({ url, running, onNav, onShow }: { readonly url: string; readonly running: boolean; readonly onNav: (url: string) => void; readonly onShow: () => void }): ReactNode {
	const [input, setInput] = useState(url);
	const [bad, setBad] = useState(false);
	const frame = useRef<HTMLIFrameElement>(null);
	useEffect(() => setInput(url), [url]);
	const go = (): void => {
		const next = previewUrl(input, location.port);
		setBad(next === null);
		if (next !== null) {
			setInput(next);
			onNav(next);
		}
	};
	return (
		<div className="browser" data-panel-body="web">
			<div className="urlbar">
				<button title={t.reload} aria-label={t.reload} onClick={() => frame.current !== null && (frame.current.src = url)} data-act="reload">
					<I.refresh />
				</button>
				<span className="u">
					{running ? <i className="dot" /> : null}
					<input value={input} aria-label={t.address} title={t.addressNote} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} data-field="url" />
				</span>
				<a href={url} target="_blank" rel="noreferrer" title={t.openInBrowser} aria-label={t.openInBrowser} data-act="open-external">
					<I.external />
				</a>
				<button className="pill show" title={t.show.address} onClick={onShow} data-act="show-model">
					<I.eye />
					{t.show.model}
				</button>
			</div>
			{bad ? <div className="pnote warn">{t.previewRefused}</div> : null}
			<iframe ref={frame} title="preview" src={url} sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" data-frame={url} />
		</div>
	);
}

/** The desktop app's page tab: the address bar over a hole the app's own view fills (state/siteview.ts). */
function SiteView({ url, running, onNav, onShow }: { readonly url: string; readonly running: boolean; readonly onNav: (url: string) => void; readonly onShow: () => void }): ReactNode {
	const hole = useRef<HTMLDivElement>(null);
	const view = useSiteView(url, hole);
	const [input, setInput] = useState(url);
	const [bad, setBad] = useState(false);
	useEffect(() => setInput(view.at), [view.at]);
	const go = (): void => {
		const next = siteUrl(input);
		setBad(next === null);
		if (next !== null) {
			setInput(next);
			onNav(next);
		}
	};
	return (
		<div className="browser" data-panel-body="web">
			<div className="urlbar">
				<button title={t.reload} aria-label={t.reload} onClick={view.reload} data-act="reload">
					<I.refresh />
				</button>
				<span className="u">
					{running || view.loading ? <i className="dot" /> : null}
					<input value={input} aria-label={t.address} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} data-field="url" />
				</span>
				<a href={view.at} target="_blank" rel="noreferrer" title={t.openInBrowser} aria-label={t.openInBrowser} data-act="open-external">
					<I.external />
				</a>
				<button className="pill show" title={t.show.address} onClick={onShow} data-act="show-model">
					<I.eye />
					{t.show.model}
				</button>
			</div>
			{bad ? <div className="pnote warn">{t.siteRefused}</div> : view.failed !== null && view.failed !== "" ? <div className="pnote warn">{view.failed}</div> : null}
			<div ref={hole} className="siteview" data-siteview={view.at} />
		</div>
	);
}
