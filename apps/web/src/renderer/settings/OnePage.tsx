import type { ReactNode } from "react";
import type { SettingsReply } from "../../shared/settings.js";
import { t } from "../i18n/index.js";
import { shortModel } from "../stream/channel.js";
import { I } from "../stream/Icons.js";
import { AppRows } from "./General.js";
import type { SettingsPage } from "./Nav.js";
import { Group } from "./parts.js";
import { UpdateRows } from "./Updates.js";
import { inIphoneApp, openIphoneSettings } from "../state/in-app.js";
import { hereName, isPhone } from "../state/phone.js";

/** A row that opens one of the pages: what it is, what is chosen, the chevron. */
const opens = (page: SettingsPage, label: string, value: string, onPage: (page: SettingsPage) => void): ReactNode => (
	<button type="button" className="srow sopen" onClick={() => onPage(page)} data-settings-page={page}>
		<span className="slabel">{label}</span>
		<span className="sval">{value}</span>
		<I.chevron />
	</button>
);

/** A phone's Settings (apps/desktop/DESIGN.md, A phone): one page. App's choices change in place; the rest are rows that open their page. */
export function OnePage({ s, onPage }: { readonly s: SettingsReply; readonly onPage: (page: SettingsPage) => void }): ReactNode {
	const current = s.profiles.find((p) => p.name === s.profile) ?? null;
	const effort = s.effort === null ? "" : (s.effort.current ?? s.effort.default ?? "");
	return (
		<>
			{inIphoneApp() ? (
				<Group title={t.settingsThisIphone}>
					<button type="button" className="srow sopen" onClick={openIphoneSettings} data-settings-page="iphone">
						<span className="slabel">{t.settingsIphoneOpen}</span>
						<span className="sval" />
						<I.chevron />
					</button>
				</Group>
			) : null}
			<Group title={t.settingsApp}>
				<AppRows />
			</Group>
			<Group title={t.settingsNewWorks}>
				{opens("general", t.settingsTier, t.tier[s.mode] ?? s.mode, onPage)}
				{opens("models", t.settingsModel, [current === null ? "\u2014" : shortModel(current.model), ...(effort === "" ? [] : [t.effort[effort] ?? effort])].join(" \u00b7 "), onPage)}
			</Group>
			<Group title={isPhone() ? hereName() : t.railHere}>
				{opens("devices", t.settingsPages.devices, "", onPage)}
				<UpdateRows />
			</Group>
		</>
	);
}
