import { useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import type { State } from "../state/model.js";
import { isLive } from "../state/live.js";
import { Warn } from "./Icons.js";

/** What the uncertain execution was, from the step that made the call. */
function what(state: State, callId: string, name: string): string {
	for (const turn of state.turns) {
		for (const item of turn.items) {
			if (item.kind === "step" && item.callId === callId) {
				const i = item.input ?? {};
				const v = name === "shell" ? i["command"] : i["path"];
				return `${t.verb[name] ?? name} ${typeof v === "string" ? v.split("\n")[0] : ""}`.trim();
			}
		}
	}
	return t.verb[name] ?? name;
}

/** An interrupted run: the host went away before it finished. Resuming continues it where the log stopped. */
export function ResumeCard({ onResume }: { readonly onResume: () => Promise<void> }): ReactNode {
	const [sent, setSent] = useState(false);
	return (
		<div className="ask resume" data-kind="resume">
			<div className="h">
				<Warn />
				{t.interrupted}
			</div>
			<button
				className="btn pri"
				disabled={sent}
				data-act="resume"
				onClick={() => {
					setSent(true);
					void onResume().finally(() => setSent(false)); // refused: the host's words are shown, and the button works again
				}}
			>
				{t.resume}
			</button>
		</div>
	);
}

/** finding #42: the open run belongs to a live process elsewhere (a terminal, another host): the page follows its log. */
export function ElsewhereCard({ pid }: { readonly pid: number }): ReactNode {
	return (
		<div className="ask" data-kind="elsewhere">
			<div className="h">{fmt(t.elsewhere, { pid })}</div>
			<div className="vnote">{t.elsewhereNote}</div>
		</div>
	);
}

/** ADR-0038: the crash window, the only place an execution is uncertain: no run is live and one was left open. A call a live
 *  run is executing (or one a stop is still cutting) is never offered for a verdict, whatever a snapshot says. */
export const uncertainOf = (s: State): NonNullable<State["snapshot"]>["uncertain"] => (s.snapshot !== null && !s.snapshot.running && s.snapshot.openRun !== null && !isLive(s) ? s.snapshot.uncertain : []);

/**
 * Executions kiso cannot vouch for: the process stopped while a tool ran,
 * so the effect may or may not have happened. The person decides for each:
 * run it again, or skip it. The run resumes when the last verdict is in.
 */
export function VerdictPanel({ state, onVerdict }: { readonly state: State; readonly onVerdict: (executionId: string, resolution: "rerun" | "abandoned") => Promise<void> }): ReactNode {
	const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
	const items = uncertainOf(state);
	if (items.length === 0) return null;
	const give = (id: string, resolution: "rerun" | "abandoned"): void => {
		setSent((s) => new Set([...s, id]));
		void onVerdict(id, resolution).finally(() => setSent((s) => new Set([...s].filter((x) => x !== id)))); // refused: the reason is shown, and the buttons work again
	};
	return (
		<div className="ask" data-kind="verdicts">
			<div className="h">
				<Warn />
				{t.verdictTitle}
			</div>
			{items.map((u) => (
				<div key={u.executionId} className="verdict" data-execution={u.executionId}>
					<pre>{what(state, u.callId, u.name)}</pre>
					<div className="vnote">{t.verdictNote}</div>
					<button className="btn pri" disabled={sent.has(u.executionId)} data-act="rerun" onClick={() => give(u.executionId, "rerun")}>
						{t.rerun}
					</button>
					<button className="btn" disabled={sent.has(u.executionId)} data-act="abandon" onClick={() => give(u.executionId, "abandoned")}>
						{t.abandon}
					</button>
				</div>
			))}
		</div>
	);
}
