import { useEffect, useState, type ReactNode } from "react";
import type { DevicesReply } from "../../shared/devices.js";
import { ago, fmt, t } from "../i18n/index.js";

async function call(revoke?: string): Promise<DevicesReply> {
	const response = await fetch("/desk/devices", { method: revoke === undefined ? "GET" : "POST", ...(revoke === undefined ? {} : { body: JSON.stringify({ revoke }) }) });
	if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { message?: string }).message ?? t.deviceFailed);
	return (await response.json()) as DevicesReply;
}

/** The Settings rows of the browsers signed in to this host, each signed out on its own: its streams end with it, a run it started does not. */
export function DeviceRows(): ReactNode {
	const [devices, setDevices] = useState<DevicesReply["devices"]>([]);
	const [failed, setFailed] = useState("");
	const read = (): void => void call().then((r) => setDevices(r.devices), () => undefined);
	useEffect(read, []);
	const signOut = (id: string, current: boolean): void =>
		void call(id).then(
			// this browser is out: the page starts again and says so
			(r) => (current ? location.reload() : (setFailed(""), setDevices(r.devices))),
			(e: unknown) => (setFailed(e instanceof Error ? e.message : t.deviceFailed), read()),
		);
	return (
		<>
			<div className="srow">
				<div className="slabel">
					{t.settingsDevices}
					<small>{t.settingsDevicesNote}</small>
				</div>
				{failed === "" ? null : <div className="sfield warnline" data-field="device-failed">{failed}</div>}
			</div>
			{devices.map((d) => (
				<div className="srow device" key={d.id} data-device={d.id} data-current={d.current}>
					<div className="slabel">
						{d.name ?? t.deviceUnnamed}
						<small>{[d.current ? t.deviceCurrent : d.lastSeen === null ? null : fmt(t.deviceSeen, { when: ago(d.lastSeen, Date.now()) }), fmt(t.deviceSince, { when: ago(d.createdAt, Date.now()) })].filter(Boolean).join(" · ")}</small>
					</div>
					<div className="sfield">
						<button className="chip" data-act="device-out" onClick={() => signOut(d.id, d.current)}>
							{t.deviceSignOut}
						</button>
					</div>
				</div>
			))}
		</>
	);
}
