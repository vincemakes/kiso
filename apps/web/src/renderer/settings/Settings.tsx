import { useCallback, useEffect, useState, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import { fetchSettings, saveSettings } from "../state/desk.js";
import type { SettingsPatch, SettingsReply } from "../../shared/settings.js";
import { Devices } from "./Devices.js";
import { General } from "./General.js";
import { Models } from "./Models.js";
import type { SettingsPage } from "./Nav.js";
import { Page } from "./parts.js";

/** One of the three Settings pages. A change reaches conversations opened after it (the permission level, every conversation that set none of its own). */
export function Settings({ page, bump = 0 }: { readonly page: SettingsPage; readonly bump?: number }): ReactNode {
	const [s, setS] = useState<SettingsReply | null>(null);
	const [failed, setFailed] = useState(false);
	const take = useCallback((reply: Promise<SettingsReply>): void => void reply.then((r) => (setS(r), setFailed(false)), () => setFailed(true)), []);
	useEffect(() => take(fetchSettings()), [take, bump]); // `bump`: read again after a model was added, changed or removed elsewhere (the sheet)
	const change = (patch: SettingsPatch): void => take(saveSettings(patch));
	return (
		<Page key={page} id={page} title={t.settingsPages[page]}>
			{failed ? <div className="setfail" role="alert">{t.settingsFailed}</div> : null}
			{page === "devices" ? <Devices /> : s === null ? null : page === "models" ? <Models s={s} change={change} reread={() => take(fetchSettings())} /> : <General s={s} change={change} />}
		</Page>
	);
}
