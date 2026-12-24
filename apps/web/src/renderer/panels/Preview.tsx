import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import type { State, Step } from "../state/model.js";
import { discoverUrls, previewUrl } from "../state/panels.js";
import { hasSiteView, siteUrl, useSiteView, type SiteView as View } from "../state/siteview.js";
import { isRunning } from "../state/taskname.js";
import { I } from "../stream/Icons.js";
import { useAnnotate } from "./Annotate.js";

/** The page is open on this computer: previews and local frames work nowhere else. */
export const here = (): boolean => /^(127\.0\.0\.1|localhost)$/.test(location.hostname);

/** A dev server's address, found in the tasks' output (the running ones' first) and the latest run's commands. */
export const foundUrls = (state: State): readonly string[] =>
	discoverUrls([...[...state.tasks].sort((a, b) => Number(isRunning(b)) - Number(isRunning(a))).flatMap((x) => x.tail), ...(state.turns.at(-1)?.items ?? []).filter((i): i is Step => i.kind === "step" && i.name === "shell").flatMap((s) => s.output?.head ?? [])], location.port);

/**
 * A page on this computer, in a sandboxed frame: only http on localhost or 127.0.0.1 (previewUrl), never this app's own host.
 * The frame is another origin, so its history cannot be read or walked from here: there is reload, but no back or forward, and
 * the address is the one opened. `onNav`: an address typed in the bar.
 * In the desktop app the frame is a real browser view instead, which may open any site and has its history (SiteView).
 */
type Props = { readonly anew?: number | undefined; readonly url: string; readonly running: boolean; readonly onNav: (url: string) => void; readonly onShow: () => void };

export function Preview(props: Props): ReactNode {
	return hasSiteView() ? <SiteView {...props} /> : <Frame {...props} />;
}

function Frame(props: Props): ReactNode {
	const frame = useRef<HTMLIFrameElement>(null);
	const { url } = props;
	return (
		<Bar {...props} at={url} check={(input) => previewUrl(input, location.port)} refused={t.previewRefused} note={t.addressNote} reload={() => frame.current !== null && (frame.current.src = url)}>
			<iframe key={props.anew} ref={frame} title="preview" src={url} sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" data-frame={url} />
		</Bar>
	);
}

/** The desktop app's page tab: the address bar over a hole the app's own view fills (state/siteview.ts). */
function SiteView(props: Props): ReactNode {
	const hole = useRef<HTMLDivElement>(null);
	const view = useSiteView(props.url, hole, undefined, props.anew);
	const notes = useAnnotate(props.url === "" ? null : view.tab, null);
	return (
		<Bar {...props} running={props.running || view.loading} at={view.at} check={siteUrl} refused={t.siteRefused} failed={view.failed} reload={() => view.go("reload")} view={view} annotate={notes.button}>
			<div ref={hole} className="siteview" data-siteview={view.at}>
				{notes.layer}
			</div>
		</Bar>
	);
}

/**
 * The bar both have: reload, the address (`check` says what it may open), open outside, show the model; then the page itself. A real
 * view (`view`) has back and forward too, its reload stops a page still loading, and main opens it outside at the address it knows.
 */
function Bar({ url, anew, at, running, onNav, onShow, check, refused, note, failed, reload, view, annotate, children }: Props & { readonly at: string; readonly check: (input: string) => string | null; readonly refused: string; readonly note?: string; readonly failed?: string | null; readonly reload: () => void; readonly view?: View; readonly annotate?: ReactNode; readonly children: ReactNode }): ReactNode {
	const [input, setInput] = useState(at);
	const [bad, setBad] = useState(false);
	// what the person is typing is theirs: an address the page arrives at meanwhile does not overwrite it (it shows once they go or leave)
	const editing = useRef(false);
	useEffect(() => void (editing.current || setInput(at)), [at]);
	const go = (): void => {
		editing.current = false;
		const next = check(input);
		setBad(next === null);
		if (next !== null) {
			setInput(next);
			onNav(next);
		}
	};
	return (
		<div className={view === undefined || url === "" ? "browser" : "browser site"} data-panel-body="web">
			<div className="urlbar">
				{view === undefined ? null : (
					<>
						<button title={t.back} aria-label={t.back} onClick={() => view.go("back")} disabled={!view.canBack} data-act="back">
							<I.back />
						</button>
						<button title={t.forward} aria-label={t.forward} onClick={() => view.go("forward")} disabled={!view.canForward} data-act="forward">
							<I.forward />
						</button>
					</>
				)}
				{view?.loading === true ? (
					<button title={t.stop} aria-label={t.stop} onClick={() => view.go("stop")} data-act="stop">
						<I.close />
					</button>
				) : (
					<button title={t.reload} aria-label={t.reload} onClick={reload} disabled={url === ""} data-act="reload">
						<I.refresh />
					</button>
				)}
				<span className="u">
					{running ? <i className="dot" /> : null}
					<input value={input} placeholder={view === undefined ? undefined : t.address} aria-label={t.address} title={note} onChange={(e) => ((editing.current = true), setInput(e.target.value))} onBlur={() => editing.current && ((editing.current = false), setInput(at))} onKeyDown={(e) => e.key === "Enter" && go()} data-field="url" />
				</span>
				{annotate}
				{view === undefined ? (
					<a href={at} target="_blank" rel="noreferrer" title={t.openInBrowser} aria-label={t.openInBrowser} data-act="open-external">
						<I.external />
					</a>
				) : (
					<button title={t.openInBrowser} aria-label={t.openInBrowser} onClick={view.outside} disabled={url === ""} data-act="open-external">
						<I.external />
					</button>
				)}
				<button className="pill show" title={t.show.address} aria-label={t.show.model} onClick={onShow} disabled={url === ""} data-act="show-model">
					<I.eye />
					<span className="pl">{t.show.model}</span>
				</button>
			</div>
			{bad ? <div className="pnote warn">{refused}</div> : failed ? <div className="pnote warn">{failed}</div> : anew !== undefined ? <div className="pnote anew" data-kind="anew">{t.pageAnew}</div> : null}
			{children}
		</div>
	);
}
