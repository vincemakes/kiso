import { useEffect, useState, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import { hasSiteView } from "../state/siteview.js";
import { Group, Row, Switch } from "./parts.js";

/** What main says of the model's `computer` tool (apps/desktop/src/computer/hold.ts): on or off (and on at the next start), macOS's two
 *  permissions when it is on, and each app allowed now, by conversation. */
interface AppsReply {
	readonly on: boolean;
	readonly next: boolean;
	readonly permitted?: boolean;
	readonly allowed?: readonly { readonly work: string; readonly app: string; readonly bundle: string; readonly level: "look" | "use"; readonly icon?: string }[];
}
const ask = (payload: unknown): Promise<AppsReply | null> => window.kisoBrowser!.call(payload).then((r) => (typeof (r as AppsReply).on === "boolean" ? (r as AppsReply) : null), () => null);

/** Settings, General: Your apps, then Allowed now. Only in the desktop app; nothing here is drawn in a browser. */
export function AppsRows(): ReactNode {
	const [s, setS] = useState<AppsReply | null>(null);
	useEffect(() => void (hasSiteView() && ask({ op: "computer-settings" }).then(setS)), []);
	if (s === null) return null;
	const take = (work: string, bundle: string): void => void window.kisoBrowser!.call({ op: "revoke-app", work, bundle }).then(() => ask({ op: "computer-settings" }).then(setS));
	return (
		<>
			<Group title={t.app.settings}>
				<Row label={t.app.switch} note={`${t.app.switchNote}${s.next !== s.on ? ` ${t.app.next}` : ""}`}>
					<Switch label={t.app.switch} on={s.next} data-act="apps" onClick={() => void ask({ op: "computer-switch", on: !s.next }).then((r) => r !== null && setS(r))} />
				</Row>
				{s.on ? (
					<Row label={t.app.macosRow} note={s.permitted === true ? t.app.macosOn : t.app.macosNote}>
						{/* the guide that opens the pane, shows the app to drag in, and sees when it is done; with both on, nothing to press */}
						{s.permitted === true ? null : <button className="sel" onClick={() => void window.kisoBrowser!.call({ op: "computer-setup" })} data-act="apps-setup">{t.app.macosOpen}</button>}
					</Row>
				) : null}
			</Group>
			{s.allowed === undefined || s.allowed.length === 0 ? null : (
				<Group title={t.app.allowed} note={t.app.allowedNote}>
					{s.allowed.map((a) => (
						<Row key={`${a.work}\n${a.bundle}`} label={a.app} note={a.level === "use" ? t.app.levelUse : t.app.levelLook} lead={a.icon === undefined ? undefined : <img className="cu-app" src={a.icon} alt="" />} data-app={a.bundle}>
							<button className="sel" onClick={() => take(a.work, a.bundle)} data-act="apps-take-back">{t.app.takeBack}</button>
						</Row>
					))}
				</Group>
			)}
		</>
	);
}
