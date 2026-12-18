import { useEffect, useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { inApp } from "../state/in-app.js";
import { checkUpdateNow, fetchUpdate, switchUpdateCheck } from "../state/update.js";
import { isNewer, type UpdateReply } from "../../shared/update.js";
import { Row, Switch } from "./parts.js";

/** The version that runs, and what is known of a newer one. */
const said = (u: UpdateReply): string =>
	[
		u.latest === null || isNewer(u.current, u.latest) ? u.current : fmt(t.updateIsLatest, { current: u.current }),
		...(u.installed != null && isNewer(u.current, u.installed) ? [fmt(t.updateOnDisk, { installed: u.installed })] : []),
		...(u.latest === null ? [t.updateUnknown] : isNewer(u.current, u.latest) ? [fmt(t.updateLatest, { latest: u.latest })] : []),
	].join(" · ");

/** The Settings rows for the check for a newer kiso web: the switch, and the version with Check now. The desktop app carries one agent and
 *  turns that check off (apps/desktop/src/host.ts), so there the version is all. */
export function UpdateRows(): ReactNode {
	const [u, setU] = useState<UpdateReply | null>(null);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		void fetchUpdate().then(setU, () => undefined);
	}, []);
	if (u === null) return null;
	if (inApp()) return <Row label={t.settingsAgentVersion} note={<span data-field="version">{fmt(t.agentInApp, { current: u.current })}</span>} />;
	return (
		<>
			<Row label={t.settingsUpdates} note={u.locked ? t.updateOffByEnv : t.settingsUpdatesNote}>
				<Switch label={t.settingsUpdates} on={u.enabled} disabled={u.locked} data-act="update-switch" data-state={u.enabled ? "on" : "off"} onClick={() => void switchUpdateCheck(!u.enabled).then(setU, () => undefined)} />
			</Row>
			<Row label={t.settingsVersion} note={<span data-field="version">{said(u)}</span>}>
				{u.enabled ? (
					<button className="sel" data-act="update-check" disabled={busy} onClick={() => (setBusy(true), void checkUpdateNow().then(setU, () => undefined).finally(() => setBusy(false)))}>
						{busy ? t.updateChecking : t.updateCheckNow}
					</button>
				) : undefined}
			</Row>
		</>
	);
}
