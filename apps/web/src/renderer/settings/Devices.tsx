import { useEffect, useState, type ReactNode } from "react";
import type { DevicesReply } from "../../shared/devices.js";
import { ago, fmt, t } from "../i18n/index.js";
import { said } from "../state/said.js";

async function call<T = DevicesReply>(ask?: { readonly revoke: string } | { readonly pair: true }): Promise<T> {
	const response = await fetch("/desk/devices", { method: ask === undefined ? "GET" : "POST", ...(ask === undefined ? {} : { body: JSON.stringify(ask) }) });
	if (!response.ok) throw new Error(said(response.status, ((await response.json().catch(() => ({}))) as { message?: string }).message));
	return (await response.json()) as T;
}

/** The Settings rows of the browsers signed in to this host, each signed out on its own: its streams end with it, a run it started does not. */
export function DeviceRows(): ReactNode {
	const [devices, setDevices] = useState<DevicesReply["devices"]>([]);
	const [failed, setFailed] = useState("");
	const [pairs, setPairs] = useState(false);
	const [link, setLink] = useState("");
	const read = (): void => void call().then((r) => (setDevices(r.devices), setPairs(r.pairs === true)), (e: unknown) => setFailed(e instanceof Error ? e.message : t.deviceFailed));
	const pair = (): void => void call<{ link: string }>({ pair: true }).then((r) => setLink(r.link), (e: unknown) => setFailed(e instanceof Error ? e.message : t.deviceFailed));
	useEffect(read, []);
	const signOut = (id: string, current: boolean): void =>
		void call({ revoke: id }).then(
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
			{pairs ? (
				<div className="srow">
					<div className="slabel">
						{t.devicePair}
						<small>{t.devicePairNote}</small>
						{link === "" ? null : <small className="pairlink" data-field="pair-link">{link}</small>}
					</div>
					<div className="sfield">
						<button className="chip" data-act="device-pair" onClick={pair}>{link === "" ? t.devicePairMake : t.devicePairAgain}</button>
					</div>
				</div>
			) : null}
			{devices.map((d) => (
				<div className="srow device" key={d.id} data-device={d.id} data-current={d.current}>
					<div className="slabel">
						{d.name ?? t.deviceUnnamed}
						<small>{[d.at, d.current ? t.deviceCurrent : d.lastSeen === null ? null : fmt(t.deviceSeen, { when: ago(d.lastSeen, Date.now()) }), fmt(t.deviceSince, { when: ago(d.createdAt, Date.now()) })].filter(Boolean).join(" · ")}</small>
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
