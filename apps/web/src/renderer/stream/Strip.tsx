import { useContext, useEffect, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { useApps, useBeside, workOf } from "../state/computer.js";
import { Logo } from "./Icons.js";
import { WorkContext } from "./links.js";

/**
 * Kiso's window beside an app it uses (apps/desktop/src/beside.ts, the owner's design of 2026-12-30). The key in the top row, while Kiso
 * holds an app in this conversation: Watch beside (⌥⌘B), or Full window back. The strip at the window's foot, beside: the bar's words
 * and keys for the page this conversation holds (the one the person has, else the one Kiso works in), in Kiso's colours; amber, and
 * amber alone, when the person has it. Its keys go the bar's own way, through Kiso Computer, and come back as the bar's: there is no
 * second holder here. Main hears which page the strip shows, and that page's bar under the app stands aside while it does.
 */
const call = (payload: object): void => void window.kisoBrowser?.call(payload).catch(() => undefined);

export function BesideKey({ work }: { readonly work: string }): ReactNode {
	const side = useBeside(), apps = useApps(work);
	if (!side.on && Object.keys(apps?.held ?? {}).length === 0) return null;
	return (
		<>
			{side.why === "small" ? <span className="hdr-err" role="status" data-field="beside-small">{t.app.besideSmall}</span> : null}
			<button className={`cu-side${side.on ? " on" : ""}`} onClick={() => call({ op: "beside" })} title={side.on ? t.app.fullTip : t.app.besideTip} data-act="beside">
				<svg className="ico" viewBox="0 0 24 24" aria-hidden="true">{side.on ? <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" /> : <><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M14.5 4.5v15" /></>}</svg>
				{side.on ? t.app.full : t.app.beside}
				{side.on ? null : <kbd>⌥⌘B</kbd>}
			</button>
		</>
	);
}

export function Strip({ running, asking }: { readonly running: boolean; readonly asking: boolean }): ReactNode {
	const id = useContext(WorkContext), apps = useApps(id), side = useBeside();
	const work = workOf(id) ?? "", held = Object.entries(apps?.held ?? {});
	const page = side.on ? (held.find(([, h]) => h === "human") ?? (running ? held.at(-1) : undefined))?.[0] : undefined;
	useEffect(() => call({ op: "computer-strip", work: page === undefined ? "" : work, page: page ?? "" }), [work, page]);
	useEffect(() => () => call({ op: "computer-strip", work: "", page: "" }), []);
	if (page === undefined) return null;
	const human = apps?.held[page] === "human", bundle = apps?.apps?.[page];
	const app = [...(apps?.named ?? [])].reverse().find((n) => n.bundle === bundle && n.app !== "")?.app ?? t.app.anApp;
	const press = (what: "stop" | "take" | "give") => (): void => call({ op: "computer-press", work, page, press: what });
	return (
		<div className={`cu-strip${human ? " human" : ""}`} data-kind="strip" data-state={human ? "human" : asking ? "ask" : "use"}>
			{human ? <i className="dot" /> : <Logo size={16} />}
			<b>{human ? t.app.youHave : asking ? t.app.waits : fmt(t.app.using, { app })}</b>
			{human ? <span className="wait">{t.app.kisoWaits}</span> : null}
			<span className="sp" />
			{human ? null : <button onClick={press("stop")} data-act="strip-stop">{t.app.stop}</button>}
			{asking && !human ? null : <button className="kp-main" onClick={press(human ? "give" : "take")} data-act={human ? "strip-give" : "strip-take"}>{human ? t.app.give : t.app.take}</button>}
		</div>
	);
}
