import type { ReactNode } from "react";
import { t } from "../i18n/index.js";
import type { State, Step } from "../state/model.js";
import { objectOf } from "../stream/Step.js";

/** The latest run's commands with the first lines they printed. The background tasks have a tab of their own (Tasks.tsx). */
export function Term({ state }: { readonly state: State }): ReactNode {
	const commands = (state.turns.at(-1)?.items ?? []).filter((i): i is Step => i.kind === "step" && i.name === "shell");
	return (
		<div data-panel-body="term">
			{commands.length === 0 ? (
				<div className="empty">{t.noCommands}</div>
			) : (
				commands.map((c) => (
					<div key={c.id} className="cmd" data-command={c.id}>
						<div className="tmeta mono">$ {objectOf(c)}</div>
						<div className="log">{(c.output?.head ?? []).join("\n") || t.noLog}</div>
					</div>
				))
			)}
		</div>
	);
}
