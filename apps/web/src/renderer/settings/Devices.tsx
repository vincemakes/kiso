import { useEffect, useState, type ReactNode } from "react";
import type { DevicesReply } from "../../shared/devices.js";
import { ago, fmt, t } from "../i18n/index.js";
import { said } from "../state/said.js";
import { I } from "../stream/Icons.js";
import { Group, Ready, Row } from "./parts.js";

async function call<T = DevicesReply>(ask?: { readonly revoke: string } | { readonly pair: true }): Promise<T> {
	const response = await fetch("/desk/devices", { method: ask === undefined ? "GET" : "POST", ...(ask === undefined ? {} : { body: JSON.stringify(ask) }) });
	if (!response.ok) throw new Error(said(response.status, ((await response.json().catch(() => ({}))) as { message?: string }).message));
	return (await response.json()) as T;
}

/** Settings, Devices: a link for another one, and the browsers signed in to this host, each signed out on its own: its streams end with it, a run it started does not. */
export function Devices(): ReactNode {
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
	const inApp = document.documentElement.dataset["lights"] !== undefined;
	return (
		<>
			{failed === "" ? null : <div className="setfail" role="alert" data-field="device-failed">{failed}</div>}
			{pairs ? (
				<Group title={t.deviceAdd}>
					<Row label={t.devicePair} note={<>{t.devicePairNote}{link === "" ? null : <span className="pairlink" data-field="pair-link">{link}</span>}</>}>
						<button className="sel" data-act="device-pair" onClick={pair}>{link === "" ? t.devicePairMake : t.devicePairAgain}</button>
					</Row>
				</Group>
			) : null}
			<Group title={t.settingsDevices} note={t.settingsDevicesNote}>
				{devices.map((d) => (
					<Row
						key={d.id}
						data-device={d.id}
						data-current={d.current}
						lead={/iPhone|iPad|Android/.test(d.name ?? "") ? <I.phone /> : <I.laptop />}
						label={d.current && inApp ? t.deviceThisApp : (d.name ?? t.deviceUnnamed)}
						note={[d.at, d.current ? t.deviceNow : d.lastSeen === null ? null : fmt(t.deviceSeen, { when: ago(d.lastSeen, Date.now()) }), fmt(t.deviceSince, { when: ago(d.createdAt, Date.now()) })].filter(Boolean).join(" · ")}
					>
						{d.current ? <Ready>{t.deviceCurrent}</Ready> : null}
						{d.current && inApp ? null : <button className="sel" data-act="device-out" onClick={() => signOut(d.id, d.current)}>{t.deviceSignOut}</button>}
					</Row>
				))}
			</Group>
		</>
	);
}
