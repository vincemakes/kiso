import { useContext, useState, type ReactNode } from "react";
import type { RunFailFrame } from "../../shared/frames.js";
import { fmt, t } from "../i18n/index.js";
import { openModelSheet } from "../home/ModelSheet.js";
import { billingOf } from "../state/providers.js";
import { startDemo } from "../state/desk.js";
import { ControlsContext } from "./ComposerMenus.js";
import { Warn } from "./Icons.js";

/** The composer's model menu, opened on its list of models (the stall card's "Another model" does the same). */
const openModels = (): boolean => dispatchEvent(new CustomEvent("kiso:open-menu", { detail: { act: "model", view: "models" } }));

/** A message sent with no model to answer it (plan 2026-12-20, section 3): no request was made and the message waits in the box; once a
 *  model is added (or the demo starts) the box sends it, once. */
export function NoModelCard({ onDemo }: { readonly onDemo: () => void }): ReactNode {
	const [starting, setStarting] = useState(false);
	return (
		<div className="ask nomodel" data-kind="no-model">
			<div className="h">
				<Warn />
				{t.noModelTitle}
			</div>
			<p>{t.noModelBody}</p>
			<button className="btn pri" onClick={() => openModelSheet()} data-act="no-model-add">{t.addModel}</button>
			<button className="btn" disabled={starting} onClick={() => (setStarting(true), void startDemo().then(onDemo, () => setStarting(false)))} data-act="no-model-demo">{t.watchDemo}</button>
		</div>
	);
}

/** A run the provider refused on the model's account (section 5): what it means and what to do, with the provider's own words one click away. */
export function FailCard({ kind, detail }: { readonly kind: RunFailFrame["kind"]; readonly detail: string }): ReactNode {
	const s = useContext(ControlsContext)?.settings ?? null;
	const row = s?.profiles.find((p) => p.name === s.profile);
	const name = row?.name ?? "";
	const provider = row?.from || t.theProvider;
	const billing = row === undefined ? undefined : billingOf(row.from);
	const title = kind === "key-refused" ? fmt(t.failKey, { name }) : kind === "no-credit" ? fmt(t.failCredit, { provider }) : fmt(t.failModel, { provider, model: row?.model ?? "" });
	return (
		<div className="ask failcard" data-kind="run-fail" data-fail={kind}>
			<div className="h">
				<Warn />
				{title}
			</div>
			<p>{kind === "key-refused" ? t.failKeyBody : kind === "no-credit" ? t.failCreditBody : t.failModelBody}</p>
			{kind === "key-refused" && row !== undefined ? <button className="btn pri" onClick={() => openModelSheet(name)} data-act="fail-change-key">{t.changeKey}</button> : null}
			{kind === "no-credit" && billing !== undefined ? <a className="btn pri" href={billing} target="_blank" rel="noopener noreferrer" data-act="fail-billing">{t.openBilling}</a> : null}
			<button className={kind === "model-not-found" ? "btn pri" : "btn"} onClick={openModels} data-act="fail-switch">{kind === "model-not-found" ? t.chooseModel : t.switchModel}</button>
			<details className="fail-detail">
				<summary>{t.details}</summary>
				{detail}
			</details>
		</div>
	);
}
