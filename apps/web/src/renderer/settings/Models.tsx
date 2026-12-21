import { useState, type ReactNode } from "react";
import type { SettingsPatch, SettingsReply } from "../../shared/settings.js";
import { openModelSheet } from "../home/ModelSheet.js";
import { modelOp } from "../state/desk.js";
import { t } from "../i18n/index.js";
import { ModelRows } from "../stream/ComposerMenus.js";
import { shortModel, shownModels } from "../stream/channel.js";
import { I } from "../stream/Icons.js";
import { Menu, Row } from "../stream/Menu.js";
import { Group, Ready, Row as Setting } from "./parts.js";

/** A field's pill: what is chosen, and the chevron that says it opens. */
const pill = (text: string, field: string): ReactNode => (
	<>
		<span data-field={field}>{text}</span>
		<I.chevron />
	</>
);

/** What new conversations run on, then every configured model with its state: Add a model, a key added or changed, a model removed
 *  (the sheet, home/ModelSheet.tsx; removing asks once, and the host says why when it refuses). */
export function Models({ s, change, reread }: { readonly s: SettingsReply; readonly change: (patch: SettingsPatch) => void; readonly reread: () => void }): ReactNode {
	const [removing, setRemoving] = useState<string | null>(null);
	const [refused, setRefused] = useState<{ readonly name: string; readonly why: string } | null>(null);
	const current = s.profiles.find((p) => p.name === s.profile) ?? null;
	const effort = s.effort === null ? "" : (s.effort.current ?? s.effort.default ?? "");
	const add = <button className="sel" data-act="settings-add-model" onClick={() => openModelSheet()}>{t.addModel}</button>;
	const remove = (name: string): void => void modelOp({ op: "remove", name }).then(() => (setRemoving(null), reread()), (e: unknown) => (setRemoving(null), setRefused({ name, why: e instanceof Error ? e.message : String(e) })));
	if (s.profiles.length === 0) return <Group title={t.settingsYourModels}><Setting label={t.noModel} note={t.settingsNoModel}>{add}</Setting></Group>;
	return (
		<>
			<Group title={t.settingsNewWorks}>
				<Setting label={t.settingsModel} note={t.settingsModelNote}>
					<Menu act="profile" end label={pill(current === null ? "—" : shortModel(current.model), "profile")}>
						{(close) => <ModelRows s={s} onPick={(profile) => (change({ profile }), close())} />}
					</Menu>
				</Setting>
				<Setting label={t.settingsEffort} note={s.effort === null ? t.settingsEffortUnknown : t.settingsEffortNote}>
					{s.effort === null ? undefined : (
						<Menu act="effort" end label={pill(t.effort[effort] ?? effort, "effort")}>
							{(close) =>
								s.effort!.levels.map((level) => (
									<Row key={level} name={t.effort[level] ?? level} {...(level === s.effort!.default ? { note: t.settingsDefault } : {})} on={level === effort} data-effort={level} onPick={() => (change({ effort: level }), close())} />
								))
							}
						</Menu>
					)}
				</Setting>
			</Group>
			<Group title={t.settingsYourModels} note={t.settingsKeysNote}>
				{shownModels(s).map(({ p, name, channel, alias }) => (
					<div key={p.name} className="sitem" data-model={p.name}>
						<Setting
							label={<><span title={p.model}>{name}</span>{p.images === true ? <span className="cm-tag">{t.readsImages}</span> : null}</>}
							note={[channel, ...(alias ? [p.name] : []), ...(p.available ? [] : [p.from === "chatgpt" ? t.settingsTerminalSignIn : p.takesKey ? t.guideNotSignedIn : p.signIn])].filter((x) => x !== "").join(" · ")}
							title={p.signIn}
						>
							{removing === p.name ? (
								<>
									<button className="sel" data-act="remove-cancel" onClick={() => setRemoving(null)}>{t.cancel}</button>
									<button className="sel danger" data-act="remove-confirm" onClick={() => remove(p.name)}>{t.settingsRemoveSure}</button>
								</>
							) : (
								<>
									{p.available ? <Ready>{p.from === "chatgpt" ? t.settingsSignedIn : t.settingsReady}</Ready> : null}
									{p.takesKey ? <button className="sel" data-act="change-key" onClick={() => openModelSheet(p.name)}>{p.available ? t.changeKey : t.settingsAddKey}</button> : null}
									<button className="sel" data-act="remove-model" onClick={() => (setRefused(null), setRemoving(p.name))}>{t.settingsRemove}</button>
								</>
							)}
						</Setting>
						{refused?.name === p.name ? <div className="pnote warn" data-kind="remove-refused">{refused.why}</div> : null}
					</div>
				))}
				<Setting label={t.settingsAnother} note={t.settingsAnotherNote}>{add}</Setting>
			</Group>
		</>
	);
}
