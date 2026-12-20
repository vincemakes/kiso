import { useState, type ReactNode } from "react";
import type { SettingsPatch, SettingsReply } from "../../shared/settings.js";
import { KeyForm } from "../home/KeyForm.js";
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

/** What new conversations run on, then every configured model with its state, and a place for a key where one is missing. */
export function Models({ s, change, reread }: { readonly s: SettingsReply; readonly change: (patch: SettingsPatch) => void; readonly reread: () => void }): ReactNode {
	const [adding, setAdding] = useState<string | null>(null);
	const current = s.profiles.find((p) => p.name === s.profile) ?? null;
	const effort = s.effort === null ? "" : (s.effort.current ?? s.effort.default ?? "");
	if (s.profiles.length === 0) return <Group title={t.settingsYourModels}><Setting label={t.noModel} note={t.settingsNoModel} /></Group>;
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
							{p.available ? (
								<Ready>{p.from === "chatgpt" ? t.settingsSignedIn : t.settingsReady}</Ready>
							) : p.takesKey && adding !== p.name ? (
								<button className="sel" data-act="add-key" onClick={() => setAdding(p.name)}>{t.settingsAddKey}</button>
							) : undefined}
						</Setting>
						{adding === p.name ? <KeyForm profile={p.name} onSaved={() => (setAdding(null), reread())} onBack={() => setAdding(null)} /> : null}
					</div>
				))}
			</Group>
		</>
	);
}
