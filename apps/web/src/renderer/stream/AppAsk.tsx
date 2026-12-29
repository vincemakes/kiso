import { useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import type { AppNamed, AppWork } from "../state/computer.js";
import type { Ask, Item } from "../state/model.js";
import { focusOf, Picture } from "./Artifacts.js";
import { Warn } from "./Icons.js";

/** one line of an app's own words, cut short: plain text, never markup */
const line = (s: string, max = 80): string => ((one) => ([...one].length > max ? `${[...one].slice(0, max - 1).join("")}…` : one))(s.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim());

/** The app's icon as main made it, or the warning sign. */
export const AppIcon = ({ apps, app }: { readonly apps: AppWork | undefined; readonly app: AppNamed }): ReactNode => ((src) => (src === undefined ? <Warn /> : <img className="cu-app" src={src} alt="" />))(app.bundle === undefined ? undefined : apps?.icons[app.bundle]);

/**
 * The question of the model's `computer` tool: once per app in a conversation (Allow in this conversation, Look only, Don't allow; a
 * look-only app has no Look only), or for one step that is asked every time (Allow once, Deny). The level goes to main before the yes:
 * the answer itself stays a yes or a no. No mono block: the title and one sentence say it.
 */
export function AppAsk({ ask, app, apps, work, items = [], onAnswer }: { readonly ask: Ask; readonly app: AppNamed; readonly apps: AppWork | undefined; readonly work: string | undefined; readonly items?: readonly Item[]; readonly onAnswer: ((decisionId: string, allow: boolean) => void) | null }): ReactNode {
	const [sent, setSent] = useState(false);
	// an app's question carries its level (use: three answers; look, a look-only app: two); a file outside the folder alone is a yes or a no
	const grant = app.act === "open" && app.level !== undefined, look = app.level === "look", file = line(app.copy?.split("/").at(-1) ?? "", 60);
	const name = line(app.app, 40);
	const answer = async (allow: boolean, level?: "look" | "use"): Promise<void> => {
		setSent(true);
		if (level !== undefined && work !== undefined) await window.kisoBrowser?.call({ op: "computer-level", work, call: ask.callId, level }).catch(() => undefined);
		onAnswer?.(ask.decisionId, allow);
	};
	const title = grant ? fmt(look ? t.app.look : t.app.use, { app: name }) : app.act === "open" ? fmt(t.app.file, { file, app: name }) : fmt(app.name === undefined ? t.app.actBare : t.app.act, { act: t.app.acts[app.act] ?? app.act, name: `"${line(app.name ?? "")}"`, app: name });
	const say = grant ? `${look ? fmt(t.app.lookOnly, { app: name }) : ""}${app.outside === true ? fmt(t.app.fileToo, { file }) : ""}${t.app.say}` : app.act === "open" ? t.app.fileSay : app.why === undefined ? "" : fmt(t.app.plain, { why: line(app.why, 160) });
	// the look's own picture, with the control ringed where it is; with no window size, the picture alone, and with no picture, the sentence
	const shot = app.picture === undefined ? undefined : items.flatMap((i) => (i.kind === "step" && i.callId === app.picture!.call ? (i.output?.artifacts ?? []) : [])).find((a) => a.kind === "image");
	const [w, h] = app.picture?.window ?? [0, 0], f = app.frame;
	const key = (label: string, allow: boolean, level: "look" | "use" | undefined, act: string, pri = false): ReactNode => (
		<button className={`btn${pri ? " pri" : ""}`} disabled={sent || onAnswer === null} onClick={() => void answer(allow, level)} data-act={act}>
			{label}
		</button>
	);
	return (
		<div className="ask" data-kind="ask" data-decision={ask.decisionId} data-app={grant ? "grant" : "step"}>
			<div className="h">
				<AppIcon apps={apps} app={app} />
				{title}
			</div>
			{shot === undefined ? null : (
				<div className="cu-pic" data-field="app-picture">
					<Picture focus={focusOf(shot)} className="cu-img" />
					{f === undefined || w <= 0 || h <= 0 ? null : <i className="cu-ring" style={{ left: `${(f[0] / w) * 100}%`, top: `${(f[1] / h) * 100}%`, width: `${(f[2] / w) * 100}%`, height: `${(f[3] / h) * 100}%` }} />}
				</div>
			)}
			{say === "" || (shot !== undefined && !grant) ? null : <div className="cu-say">{say}</div>}
			{grant ? [key(look ? t.app.allowLook : t.app.allow, true, look ? "look" : "use", "allow", true), look ? null : key(t.app.lookBtn, true, "look", "look"), key(t.app.no, false, undefined, "deny")] : [key(t.app.once, true, undefined, "allow", true), key(t.deny, false, undefined, "deny")]}
		</div>
	);
}

/** What main said of a group's calls that is not a question: an app refused, macOS asking; in the last group, a permission taken away. */
export function AppNotes({ apps, calls, last }: { readonly apps: AppWork | undefined; readonly calls: readonly string[]; readonly last: boolean }): ReactNode {
	const turnOn = (): void => void window.kisoBrowser?.call({ op: "computer-setup" }).catch(() => undefined);
	return (
		<>
			{apps?.named
				.filter((n) => calls.includes(n.call) && (n.refused !== undefined || n.waiting === true))
				.map((n) => (
					<div key={n.call} className="cu-line" data-kind={n.waiting === true ? "app-macos" : "app-refused"}>
						<AppIcon apps={apps} app={n} />
						{n.waiting === true ? t.app.macos : fmt(t.app.refused, { app: line(n.app, 40), why: line(n.refused ?? "", 120) })}
					</div>
				))}
			{apps?.gone === undefined || !last ? null : (
				<div className="cu-line fail" data-kind="app-gone">
					{t.app.gone[apps.gone]}
					<button className="pill" onClick={turnOn} data-act="app-turn-on">{t.app.turnOn}</button>
				</div>
			)}
		</>
	);
}
