import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ModelTest, SettingsReply } from "../../shared/settings.js";
import { Dialog } from "../rail/GitDialogs.js";
import { fmt, t } from "../i18n/index.js";
import { modelOp } from "../state/desk.js";
import { nameFor, PROVIDERS, type Provider } from "../state/providers.js";

/** Open the sheet from anywhere (the home line, a card, Settings): `name` changes that profile's key instead of adding a model. */
export const openModelSheet = (name?: string): boolean => dispatchEvent(new CustomEvent("kiso:add-model", { detail: name ?? null }));

/** The sheet the page was asked to open (`kiso:add-model`), and its close. */
export function useSheetRequests(): readonly [{ readonly name: string | null } | null, (open: null) => void] {
	const [sheet, setSheet] = useState<{ readonly name: string | null } | null>(null);
	useEffect(() => {
		const open = (e: Event): void => setSheet({ name: (e as CustomEvent<string | null>).detail });
		addEventListener("kiso:add-model", open);
		return () => removeEventListener("kiso:add-model", open);
	}, []);
	return [sheet, setSheet];
}

/** The sentence for a test's outcome; a failure other than a refused key may still be saved. */
const said = (r: ModelTest): string =>
	r.outcome === "works" ? fmt(t.msWorks, { model: r.model, s: (r.latencyMs / 1000).toFixed(1) }) : r.outcome === "unreachable" ? t.msUnreachable : r.outcome === "failed" ? (r.status === undefined ? t.msFailedNoStatus : fmt(t.msFailed, { status: r.status })) : t.msOutcome[r.outcome]!;

/**
 * Add a model (plan 2026-12-20, section 4): a provider, its key, "Test and save". The key goes to the host with the request and the field
 * is emptied at once; it is held in memory only (never in the page's state or markup) so "Save anyway" can send it again, and dropped when
 * the sheet closes or the test settles it. With `name`, the same sheet changes that profile's key.
 */
export function ModelSheet({ settings, name, onSaved, onClose }: { readonly settings: SettingsReply | null; readonly name: string | null; readonly onSaved: (s: SettingsReply) => void; readonly onClose: () => void }): ReactNode {
	const row = name === null ? undefined : settings?.profiles.find((p) => p.name === name);
	const [picked, setPicked] = useState<Provider | null>(() => (name === null ? null : (PROVIDERS.find((p) => p.id === row?.from) ?? PROVIDERS.at(-1)!)));
	const [model, setModel] = useState(picked?.model ?? "");
	const [url, setUrl] = useState("");
	const [field, setField] = useState("");
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState<ModelTest | null>(null);
	const [error, setError] = useState<string | null>(null);
	const key = useRef("");
	const close = (): void => ((key.current = ""), onClose());
	const pick = (p: Provider): void => (setPicked(p), setModel(p.model), setResult(null), setError(null));
	const run = (anyway: boolean): void => {
		if (picked === null) return;
		if (field !== "") key.current = field;
		setField("");
		const baseUrl = picked.id === "other" ? url.trim() : picked.baseUrl;
		const body = name !== null ? { op: "key", name, key: key.current } : { op: "add", name: nameFor(picked, baseUrl ?? "", settings?.profiles.map((p) => p.name) ?? []), kind: picked.kind, model: model.trim(), ...(baseUrl === undefined ? {} : { baseUrl }), ...(key.current === "" ? {} : { key: key.current }) };
		setBusy(true);
		setError(null);
		void modelOp({ ...body, ...(anyway ? { anyway: true } : {}) }).then(
			(reply) => {
				setBusy(false);
				setResult(reply.test ?? null);
				if (reply.saved || reply.test?.outcome === "key-refused") key.current = "";
				if (!reply.saved) return;
				onSaved(reply.settings);
				if (reply.test === undefined) close(); // saved without a test: nothing more to say
			},
			(e: unknown) => (setBusy(false), setError(e instanceof Error ? e.message : String(e))),
		);
	};
	const done = result?.outcome === "works";
	const needsKey = picked !== null && picked.keys !== undefined;
	const ready = picked !== null && (name !== null ? field !== "" || key.current !== "" : model.trim() !== "" && (picked.id !== "other" || url.trim() !== "") && (!needsKey || field !== "" || key.current !== ""));
	const failed = result !== null && !done;
	return (
		<Dialog
			kind="model"
			title={name !== null ? fmt(t.msChangeTitle, { name }) : t.msTitle}
			sub={t.msSub}
			busy={busy}
			off={!ready && !done}
			noCancel={done}
			error={error}
			confirm={done ? t.msDone : t.msTest}
			onConfirm={() => (done ? close() : run(false))}
			onCancel={close}
			{...(failed && result.outcome !== "key-refused" ? { alt: { label: t.msAnyway, onClick: () => run(true) } } : {})}
		>
			{name === null ? (
				<div className="ms-prov" role="radiogroup" aria-label={t.msProvider}>
					{PROVIDERS.map((p) => (
						<button key={p.id} type="button" role="radio" aria-checked={picked?.id === p.id} className={picked?.id === p.id ? "on" : undefined} disabled={busy || done} onClick={() => pick(p)} data-provider={p.id}>
							{p.id === "other" ? t.msOther : p.name}
						</button>
					))}
				</div>
			) : null}
			{picked === null ? null : (
				<form onSubmit={(e) => (e.preventDefault(), ready && !busy && run(false))}>
					{picked.id === "other" && name === null ? (
						<>
							<label className="dlg-l" htmlFor="ms-url">{t.msUrl}</label>
							<input id="ms-url" className="dlg-in" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:8080/v1" spellCheck={false} data-field="base-url" />
						</>
					) : null}
					{name === null ? (
						<>
							<label className="dlg-l" htmlFor="ms-model">{t.msModel}</label>
							<input id="ms-model" className="dlg-in" value={model} onChange={(e) => setModel(e.target.value)} spellCheck={false} data-field="model-id" />
						</>
					) : null}
					{picked.id === "chatgpt" ? (
						<p className="ms-note">{t.msChatgpt}</p>
					) : (
						<>
							<label className="dlg-l" htmlFor="ms-key">
								{picked.id === "other" ? t.msKeyOptional : t.msKey}
							</label>
							<input id="ms-key" className="dlg-in" type="password" value={field} onChange={(e) => setField(e.target.value)} autoComplete="off" spellCheck={false} placeholder={key.current !== "" ? t.msKeyHeld : ""} data-field="key" />
							{picked.keys === undefined ? null : <a className="ms-where" href={picked.keys} target="_blank" rel="noopener noreferrer" data-act="where-key">{t.msWhere}</a>}
						</>
					)}
				</form>
			)}
			{result === null ? null : (
				<div className={`ms-out ${done ? "ok" : "bad"}`} data-kind="model-test" data-outcome={result.outcome}>
					{said(result)}
				</div>
			)}
		</Dialog>
	);
}
