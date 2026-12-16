import type { ReactNode } from "react";
import type { WorkRow } from "../../shared/history.js";
import { t } from "../i18n/index.js";

/** Where the conversation and its box would be, for a Work whose log cannot be read: why, and which file. Nothing can be sent to it. */
export function Unreadable({ log }: { readonly log: NonNullable<WorkRow["unreadable"]> }): ReactNode {
	return (
		<div className="scroll">
			<div className="col">
				<div className="run-end bad" role="alert" data-kind="unreadable">
					<b>{t.unreadableWork}</b>
					<div>{log.why}</div>
					<code>{log.path}</code>
				</div>
			</div>
		</div>
	);
}
