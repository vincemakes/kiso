import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import { fetchSettings, saveSettings } from "../state/desk.js";
import { isPhone, onPhone } from "../state/phone.js";
import type { SettingsPatch, SettingsReply } from "../../shared/settings.js";
import { Devices } from "./Devices.js";
import { General, Tiers } from "./General.js";
import { Models } from "./Models.js";
import type { SettingsPage } from "./Nav.js";
import { OnePage } from "./OnePage.js";
import { Page } from "./parts.js";

/** One of the three Settings pages, or a phone's one page ("all") whose rows open them. A change reaches conversations opened after it (the permission level, every conversation that set none of its own). */
export function Settings({ page, bump = 0, onPage }: { readonly page: SettingsPage | "all"; readonly bump?: number; readonly onPage?: (page: SettingsPage) => void }): ReactNode {
	const phone = useSyncExternalStore(onPhone, isPhone);
	const [s, setS] = useState<SettingsReply | null>(null);
	const [failed, setFailed] = useState(false);
	const take = useCallback((reply: Promise<SettingsReply>): void => void reply.then((r) => (setS(r), setFailed(false)), () => setFailed(true)), []);
	useEffect(() => take(fetchSettings()), [take, bump]); // `bump`: read again after a model was added, changed or removed elsewhere (the sheet)
	const change = (patch: SettingsPatch): void => take(saveSettings(patch));
	return (
		<Page key={page} id={page} title={page === "all" ? t.settings : phone && page === "general" ? t.settingsTier : t.settingsPages[page]}>
			{failed ? <div className="setfail" role="alert">{t.settingsFailed}</div> : null}
			{page === "devices" ? <Devices /> : s === null ? null : page === "all" ? <OnePage s={s} onPage={onPage ?? (() => undefined)} /> : page === "models" ? <Models s={s} change={change} reread={() => take(fetchSettings())} /> : phone ? <Tiers s={s} change={change} titled={false} /> : <General s={s} change={change} />}
		</Page>
	);
}
