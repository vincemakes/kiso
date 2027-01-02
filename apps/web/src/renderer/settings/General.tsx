import { useState, type ReactNode } from "react";
import type { SettingsPatch, SettingsReply } from "../../shared/settings.js";
import { t, tiersInOrder } from "../i18n/index.js";
import { inIphoneApp } from "../state/in-app.js";
import { notifyState, turnOff, turnOn, type NotifyState } from "../state/notify.js";
import { chooseSteps, useSteps } from "../state/steps.js";
import { chooseTheme, themeNow, THEMES } from "../state/theme.js";
import { Group, Row, Switch } from "./parts.js";
import { UpdateRows } from "./Updates.js";
import { AppsRows } from "./Apps.js";

/** App's everyday choices, all on this device: the theme, each step, notifications. */
export function AppRows(): ReactNode {
	const [notify, setNotify] = useState<NotifyState>(notifyState);
	const [theme, setTheme] = useState(themeNow);
	const steps = useSteps();
	return (
		<>
			<Row label={t.settingsTheme} note={t.settingsThemeNote}>
				<span className="seg" role="radiogroup" aria-label={t.settingsTheme}>
					{THEMES.map((name) => (
						<button type="button" key={name} role="radio" aria-checked={name === theme} data-theme-choice={name} onClick={() => setTheme(chooseTheme(name))}>
							{t.theme[name]}
						</button>
					))}
				</span>
			</Row>
			<Row label={t.settingsSteps} note={t.settingsStepsNote}>
				<Switch label={t.settingsSteps} on={steps} data-act="steps" onClick={() => chooseSteps(!steps)} />
			</Row>
{inIphoneApp() ? null : ( // Kiso for iPhone has notifications of its own, in its Settings
							<Row label={t.settingsNotify} note={notify === "blocked" ? t.notifyBlocked : notify === "unsupported" ? t.notifyUnsupported : document.documentElement.dataset["lights"] === undefined ? t.settingsNotifyNote : t.settingsNotifyNoteApp}>
				<Switch label={t.settingsNotify} on={notify === "on"} disabled={notify === "blocked" || notify === "unsupported"} data-act="notify" data-field="notify" data-state={notify} onClick={() => (notify === "on" ? setNotify(turnOff()) : void turnOn().then(setNotify))} />
			</Row>
			)}
		</>
	);
}

/** The levels new conversations start with, all four said; on a phone's page of their own the page's heading names them. */
export const Tiers = ({ s, change, titled = true }: { readonly s: SettingsReply; readonly change: (patch: SettingsPatch) => void; readonly titled?: boolean }): ReactNode => (
	<Group title={titled ? t.settingsTier : undefined} note={t.settingsTierNote}>
		<div role="radiogroup" aria-label={t.settingsTier}>
			{tiersInOrder(s.modes).map((m) => (
				<button type="button" key={m.value} className="srow" role="radio" aria-checked={m.value === s.mode} data-tier={m.value} onClick={() => change({ mode: m.value })}>
					<i className="choice" />
					<span className="slabel">
						{t.tier[m.value] ?? m.label}
						<small>{t.tierNote[m.value] ?? ""}</small>
					</span>
				</button>
			))}
		</div>
	</Group>
);

/** The level new conversations start with, then what belongs to this device and this kiso. */
export function General({ s, change }: { readonly s: SettingsReply; readonly change: (patch: SettingsPatch) => void }): ReactNode {
	return (
		<>
			<Tiers s={s} change={change} />
			<AppsRows />
			<Group title={t.settingsApp}>
				<AppRows />
				<UpdateRows />
			</Group>
		</>
	);
}
