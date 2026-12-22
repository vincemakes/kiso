import { useSyncExternalStore, type ReactNode } from "react";
import { isPhone, onPhone } from "../state/phone.js";
import { Settings } from "./Settings.js";
import { t } from "../i18n/index.js";
import { Gear, I } from "../stream/Icons.js";

export type SettingsPage = "general" | "models" | "devices";
const ICONS = { general: <Gear />, models: <I.cube />, devices: <I.phone /> } as const;

/** The sidebar while Settings is open: the way back, and the three pages; on a phone, Settings' one page, read again each time it shows. */
export function SettingsNav({ page, onPage, onBack, shown = 0 }: { readonly page: SettingsPage; readonly onPage: (page: SettingsPage) => void; readonly onBack: () => void; readonly shown?: number }): ReactNode {
	const phone = useSyncExternalStore(onPhone, isPhone);
	if (phone)
		return (
			<nav className="side-in setnav" data-kind="settings-nav">
				<button className="item back glass" onClick={onBack} aria-label={t.settingsBack} data-act="settings-back">
					<I.back />
				</button>
				<Settings page="all" bump={shown} onPage={onPage} />
			</nav>
		);
	return (
		<nav className="side-in setnav" data-kind="settings-nav">
			<button className="item back" onClick={onBack} data-act="settings-back">
				<I.back />
				{t.settingsBack}
			</button>
			<div className="grp">{t.settings}</div>
			{(["general", "models", "devices"] as const).map((id) => (
				<button key={id} className={`item${id === page ? " on" : ""}`} aria-current={id === page ? "page" : undefined} onClick={() => onPage(id)} data-settings-page={id}>
					{ICONS[id]}
					{t.settingsPages[id]}
				</button>
			))}
		</nav>
	);
}
