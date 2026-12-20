import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { SettingsReply } from "../../shared/settings.js";
import type { WorkFolders } from "../state/folders.js";
import { t, tiersInOrder } from "../i18n/index.js";
import { channelOf, shortModel, shownModels } from "./channel.js";
import { Effort } from "./Effort.js";
import { I } from "./Icons.js";
import { Menu, Row } from "./Menu.js";

/** What the composer's pills read and change: this Work's settings, and the calls that change its tier, model and effort. */
export interface Controls {
	readonly settings: SettingsReply | null;
	readonly setTier: (mode: string) => Promise<void>;
	readonly setModel: (patch: { readonly profile?: string; readonly effort?: string }) => Promise<void>;
	/** the files `@` can name in this Work's folder (fetched when the picker first opens) */
	readonly atFiles: () => Promise<readonly string[]>;
	readonly folders: WorkFolders;
	/** changes when the Work's folders do: the `@` list is read again */
	readonly envVersion: number;
	/** read the settings again (a model was added, the demo started) */
	readonly reread: () => void;
}
export const ControlsContext = createContext<Controls | null>(null);

/** The Work's access level: read-only, ask, edits allowed, full access; a change reaches this Work only. */
export function TierMenu({ c }: { readonly c: Controls }): ReactNode {
	const mode = c.settings?.mode ?? "default";
	return (
		<Menu act="tier" end label={<span data-field="tier-pill">{t.tier[mode] ?? mode}</span>}>
			{(close) =>
				tiersInOrder(c.settings?.modes ?? []).map((m) => (
					<Row key={m.value} icon={TIER_ICON[m.value]} name={t.tier[m.value] ?? m.label} under={t.tierNote[m.value] ?? ""} on={m.value === mode} data-tier={m.value} onPick={() => void c.setTier(m.value).then(close)} />
				))
			}
		</Menu>
	);
}
const TIER_ICON: Readonly<Record<string, ReactNode>> = { plan: <I.eye />, default: <I.hand />, "accept-edits": <I.pen />, "full-access": <I.shield /> };

/** The models of the shared configuration, one row each with its channel at the end: grey with the reason when it cannot run. */
export function ModelRows({ s, onPick }: { readonly s: SettingsReply; readonly onPick: (profile: string) => void }): ReactNode {
	return shownModels(s).map(({ p, name, channel, alias }) => {
		const why = p.available ? null : p.from === "chatgpt" ? t.settingsNotSignedIn : t.guideNotSignedIn;
		const note = [alias ? p.name : "", channel, why ?? ""].filter((x) => x !== "").join(" · ");
		return <Row key={p.name} name={name} {...(note === "" ? {} : { note })} on={p.name === s.profile} off={!p.available} title={p.model} data-profile={p.name} onPick={() => onPick(p.name)} />;
	});
}

/** The Work's model and effort: a card with the effort's slider, whose model name opens the list of models in its place. */
export function ModelMenu({ c, running, end }: { readonly c: Controls; readonly running: boolean; readonly end: boolean }): ReactNode {
	const s = c.settings;
	const current = s?.profiles.find((p) => p.name === s.profile) ?? null;
	const name = current === null ? t.noModel : shortModel(current.model);
	const full = current === null ? name : [name, channelOf(current.from)].filter((x) => x !== "").join(" · ");
	const levels = s?.effort?.levels ?? [];
	// the effort that will be used: the one chosen, else the route's preset; null where the route states none
	const saved = s?.effort?.current ?? s?.effort?.default ?? null;
	const card = levels.length > 1;
	const [list, setList] = useState(false);
	const [moved, setMoved] = useState<string | null>(null);
	const [err, setErr] = useState<string | null>(null);
	const shown = moved ?? saved;
	// a refusal is said in the menu, never swallowed
	const refused = (e: unknown): void => setErr(e instanceof Error ? e.message : String(e));
	const asked = useRef<string | null>(null);
	const save = (effort: string): void => {
		if (effort === (asked.current ?? saved)) return setMoved(asked.current);
		asked.current = effort;
		setMoved(effort);
		// saved, or put back: either way what the host answered is shown, unless a later choice is on its way
		void c.setModel({ effort }).then(() => setErr(null), refused).then(() => void (asked.current === effort && ((asked.current = null), setMoved(null))));
	};
	// a model picked: back to its effort once the host has answered, or done when it has none
	const picked = useRef<(() => void) | null>(null);
	const done = (close: () => void): void => (card ? setList(false) : close());
	useEffect(() => {
		const close = picked.current;
		picked.current = null;
		if (close !== null) done(close);
	}, [s]);
	const pick = (profile: string, close: () => void): void => {
		if (profile === s?.profile) return done(close);
		picked.current = close;
		void c.setModel({ profile }).then(() => setErr(null), (e: unknown) => ((picked.current = null), refused(e)));
	};
	const onCard = card && !list;
	return (
		<Menu
			act="model"
			end={end}
			view={onCard ? "effort" : "models"}
			onOpen={(view) => (setList(view === "models" && card), setErr(null))}
			onBack={() => list && card && (setList(false), true)}
			disabled={s === null || s.profiles.length === 0}
			{...(running ? { title: t.modelNextRun } : {})}
			label={
				<>
					<span data-field="model-pill" title={current === null ? undefined : `${full}\n${current.model}`}>{name}</span>
					{shown !== null ? <span className="sub" data-field="effort-pill">{t.effort[shown] ?? shown}</span> : null}
				</>
			}
		>
			{(close) => (
				<>
					{onCard ? (
						<Effort model={full} levels={levels} at={shown} preset={s?.effort?.default ?? null} onMove={setMoved} onSave={save} onModels={() => setList(true)} close={close} />
					) : (
						<div className="cm-list">{s === null ? null : <ModelRows s={s} onPick={(p) => pick(p, close)} />}</div>
					)}
					{err !== null ? <div className="cm-err" data-kind="model-refused" role="alert">{err}</div> : null}
				</>
			)}
		</Menu>
	);
}

/** `@`: the folder's files whose path holds what was typed after it, at most eight; arrows and Enter or a click pick one. The typing goes on in
 *  the box, so the rows take no focus; the mouse and the arrows move the one highlight. */
export function AtPicker({ query, files, active, onActive, onPick }: { readonly query: string; readonly files: readonly string[]; readonly active: number; readonly onActive: (n: number) => void; readonly onPick: (path: string) => void }): ReactNode {
	const hits = atHits(files, query);
	return (
		<div className="cmenu atp" role="listbox" data-kind="at-picker">
			{hits.length === 0 ? <div className="cm-h">{t.atNone}</div> : null}
			{hits.map((path, i) => (
				<button type="button" tabIndex={-1} key={path} className="cm-i" role="option" aria-selected={i === active} {...(i === active ? { "data-lit": "" } : {})} data-at={path} title={path} onPointerMove={() => void (i !== active && onActive(i))} onMouseDown={(e) => (e.preventDefault(), onPick(path))}>
					<I.file />
					<span className="cm-t"><b>{path.split("/").pop()}</b></span>
					<small>{path}</small>
				</button>
			))}
		</div>
	);
}

/** The picker's matches: the path holds the query (any case), the file name's own matches first. */
export const atHits = (files: readonly string[], query: string): readonly string[] => {
	const q = query.toLowerCase();
	const hit = files.filter((f) => f.toLowerCase().includes(q));
	return [...hit.filter((f) => (f.split("/").pop() ?? "").toLowerCase().includes(q)), ...hit.filter((f) => !(f.split("/").pop() ?? "").toLowerCase().includes(q))].slice(0, 8);
};
