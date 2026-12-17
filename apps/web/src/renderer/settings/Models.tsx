import { useState, type ReactNode } from "react";
import type { SettingsPatch, SettingsReply } from "../../shared/settings.js";
import { KeyForm } from "../home/KeyForm.js";
import { t } from "../i18n/index.js";
import { Menu } from "../stream/ComposerMenus.js";
import { I } from "../stream/Icons.js";
import { Group, Ready, Row } from "./parts.js";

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
	if (s.profiles.length === 0) return <Group title={t.settingsYourModels}><Row label={t.noModel} note={t.settingsNoModel} /></Group>;
	const twice = new Set(s.profiles.map((p) => p.model).filter((m, i, all) => all.indexOf(m) !== i));
	return (
		<>
			<Group title={t.settingsNewWorks}>
				<Row label={t.settingsModel} note={t.settingsModelNote}>
					<Menu act="profile" down label={pill(current?.model ?? "—", "profile")}>
						{(close) =>
							s.profiles.map((p) => (
								<button type="button" key={p.name} className="cm-i one" role="menuitemradio" aria-checked={p.name === s.profile} disabled={!p.available} data-profile={p.name} title={`${p.model} · ${p.name}`} onClick={() => (change({ profile: p.name }), close())}>
									<b>{p.model}</b>
									{p.images === true ? <span className="cm-tag">{t.readsImages}</span> : null}
									<small>{p.available ? p.name : p.from === "chatgpt" ? t.settingsNotSignedIn : t.guideNotSignedIn}</small>
									{p.name === s.profile ? <I.check /> : <span className="cm-nock" />}
								</button>
							))
						}
					</Menu>
				</Row>
				<Row label={t.settingsEffort} note={s.effort === null ? t.settingsEffortUnknown : t.settingsEffortNote}>
					{s.effort === null ? undefined : (
						<Menu act="effort" down label={pill(t.effort[effort] ?? effort, "effort")}>
							{(close) =>
								s.effort!.levels.map((level) => (
									<button type="button" key={level} className="cm-i one" role="menuitemradio" aria-checked={level === effort} data-effort={level} onClick={() => (change({ effort: level }), close())}>
										<b>{t.effort[level] ?? level}</b>
										<small>{level === s.effort!.default ? t.settingsDefault : ""}</small>
										{level === effort ? <I.check /> : <span className="cm-nock" />}
									</button>
								))
							}
						</Menu>
					)}
				</Row>
			</Group>
			<Group title={t.settingsYourModels} note={t.settingsKeysNote}>
				{s.profiles.map((p) => (
					<div key={p.name} className="sitem" data-model={p.name}>
						<Row
							label={<>{p.model}{p.images === true ? <span className="cm-tag">{t.readsImages}</span> : null}</>}
							note={[t.providers[p.from] ?? p.from, ...(twice.has(p.model) ? [p.name] : []), ...(p.available ? [] : [p.from === "chatgpt" ? t.settingsTerminalSignIn : p.takesKey ? t.guideNotSignedIn : p.signIn])].filter((x) => x !== "").join(" · ")}
							title={p.signIn}
						>
							{p.available ? (
								<Ready>{p.from === "chatgpt" ? t.settingsSignedIn : t.settingsReady}</Ready>
							) : p.takesKey && adding !== p.name ? (
								<button className="sel" data-act="add-key" onClick={() => setAdding(p.name)}>{t.settingsAddKey}</button>
							) : undefined}
						</Row>
						{adding === p.name ? <KeyForm profile={p.name} onSaved={() => (setAdding(null), reread())} onBack={() => setAdding(null)} /> : null}
					</div>
				))}
			</Group>
		</>
	);
}
