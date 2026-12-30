import { useEffect, useState, type ReactNode } from "react";
import type { Device, DevicesReply } from "../../shared/devices.js";
import { ago, fmt, t } from "../i18n/index.js";
import { inApp } from "../state/in-app.js";
import { said } from "../state/said.js";
import { I } from "../stream/Icons.js";
import { Group, Ready, Row } from "./parts.js";
import { qr } from "./qr.js";

async function call<T = DevicesReply>(ask?: { readonly revoke: string } | { readonly pair: true } | { readonly phone: true }): Promise<T> {
	const response = await fetch("/desk/devices", { method: ask === undefined ? "GET" : "POST", ...(ask === undefined ? {} : { body: JSON.stringify(ask) }) });
	if (!response.ok) throw new Error(said(response.status, ((await response.json().catch(() => ({}))) as { message?: string }).message));
	return (await response.json()) as T;
}

/** A code for Kiso for iPhone (ADR-0074 § 2), drawn as a QR code: the text is no link, and works once for two minutes. */
function PairPhone({ failed, phones, read, children }: { readonly failed: (message: string) => void; readonly phones: readonly string[]; readonly read: () => void; readonly children: ReactNode }): ReactNode {
	const [made, setMade] = useState<{ readonly text: string; readonly at: number; readonly known: readonly string[] } | null>(null);
	const [now, setNow] = useState(Date.now());
	// while a code is up, the list is read every 2 s: the phone that used it takes its place
	useEffect(() => (made === null ? undefined : ((tick, look) => () => (clearInterval(tick), clearInterval(look)))(setInterval(() => setNow(Date.now()), 1_000), setInterval(read, 2_000))), [made]);
	const make = (): void => void call<{ pair: string }>({ phone: true }).then((r) => (setMade({ text: r.pair, at: Date.now(), known: phones }), setNow(Date.now())), (e: unknown) => failed(e instanceof Error ? e.message : t.deviceFailed));
	const left = made === null ? 0 : Math.max(0, 120 - Math.floor((now - made.at) / 1_000));
	useEffect(() => void (made !== null && (left === 0 || phones.some((id) => !made.known.includes(id))) && setMade(null)), [phones, made, left]);
	const m = made === null || left === 0 ? null : qr(made.text);
	const host = made === null ? "" : new URL((JSON.parse(atob(made.text.split(" ")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { u: string }).u).host;
	return (
		<Group title={t.phones} note={t.phonesNote}>
			{m === null ? null : (
				<div className="pairqr" data-field="pair-qr">
					<svg viewBox={`-4 -4 ${m.length + 8} ${m.length + 8}`} shapeRendering="crispEdges" role="img" aria-label={t.phoneQr}><path d={m.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("")} /></svg>
					{fmt(t.phoneLeft, { left: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` })}
				</div>
			)}
			{children}
			<Row label={t.phonePair} note={t.phonePairNote}>
				<button className="sel" data-act="phone-pair" onClick={make}>{m === null ? t.phonePair : t.devicePairAgain}</button>
			</Row>
			{m === null ? null : <Row label={t.phoneAddress}><span className="pairhost">{host}</span></Row>}
		</Group>
	);
}

/** Settings, Devices: a link for another one, and the browsers signed in to this host, each signed out on its own: its streams end with it, a run it started does not. */
export function Devices(): ReactNode {
	const [devices, setDevices] = useState<DevicesReply["devices"]>([]);
	const [failed, setFailed] = useState("");
	const [pairs, setPairs] = useState(false);
	const [phones, setPhones] = useState(false);
	const [link, setLink] = useState("");
	const read = (): void => void call().then((r) => (setDevices(r.devices), setPairs(r.pairs === true), setPhones(r.phones === true)), (e: unknown) => setFailed(e instanceof Error ? e.message : t.deviceFailed));
	const pair = (): void => void call<{ link: string }>({ pair: true }).then((r) => setLink(r.link), (e: unknown) => setFailed(e instanceof Error ? e.message : t.deviceFailed));
	useEffect(read, []);
	const signOut = (id: string, current: boolean): void =>
		void call({ revoke: id }).then(
			// this browser is out: the page starts again and says so
			(r) => (current ? location.reload() : (setFailed(""), setDevices(r.devices))),
			(e: unknown) => (setFailed(e instanceof Error ? e.message : t.deviceFailed), read()),
		);
	const row = (d: Device): ReactNode => (
		<Row
			key={d.id}
			data-device={d.id}
			data-current={d.current}
			lead={d.phone === true || /iPhone|iPad|Android/.test(d.name ?? "") ? <I.phone /> : <I.laptop />}
			label={d.current && inApp() ? t.deviceThisApp : (d.name ?? t.deviceUnnamed)}
			note={[d.at, d.current ? t.deviceNow : d.lastSeen === null ? null : fmt(t.deviceSeen, { when: ago(d.lastSeen, Date.now()) }), fmt(t.deviceSince, { when: ago(d.createdAt, Date.now()) })].filter(Boolean).join(" · ")}
		>
			{d.current ? <Ready>{t.deviceCurrent}</Ready> : null}
			{d.current && inApp() ? null : <button className="sel" data-act="device-out" onClick={() => signOut(d.id, d.current)}>{t.deviceSignOut}</button>}
		</Row>
	);
	return (
		<>
			{failed === "" ? null : <div className="setfail" role="alert" data-field="device-failed">{failed}</div>}
			{phones ? <PairPhone failed={setFailed} phones={devices.filter((d) => d.phone === true).map((d) => d.id)} read={read}>{devices.filter((d) => d.phone === true).map(row)}</PairPhone> : null}
			{pairs ? (
				<Group title={t.deviceAdd}>
					<Row label={t.devicePair} note={<>{t.devicePairNote}{link === "" ? null : <span className="pairlink" data-field="pair-link">{link}</span>}</>}>
						<button className="sel" data-act="device-pair" onClick={pair}>{link === "" ? t.devicePairMake : t.devicePairAgain}</button>
					</Row>
				</Group>
			) : null}
			<Group title={t.settingsDevices} note={t.settingsDevicesNote}>
				{devices.filter((d) => d.phone !== true || !phones).map(row)}
			</Group>
		</>
	);
}
