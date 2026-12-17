import { useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { saveKey } from "../state/desk.js";

/**
 * One profile's key, for the first-run guide and Settings. The key goes to the host once and the field is emptied at the same moment:
 * it is never kept in the page's state, never echoed, and what comes back is only whether it was kept.
 */
export function KeyForm({ profile, onSaved, onBack }: { readonly profile: string; readonly onSaved: () => void; readonly onBack: () => void }): ReactNode {
	const [field, setField] = useState("");
	const [refused, setRefused] = useState(false);
	const submit = (): void => {
		const key = field;
		setField("");
		if (key !== "") void saveKey(profile, key).then(onSaved, () => setRefused(true));
	};
	return (
		<form className="keyform" onSubmit={(e) => (e.preventDefault(), submit())}>
			<label>
				{fmt(t.guideKeyFor, { name: profile })}
				<input type="password" autoFocus value={field} onChange={(e) => setField(e.target.value)} autoComplete="off" spellCheck={false} data-field="key" />
			</label>
			{refused ? <div className="pnote warn">{t.guideRefused}</div> : null}
			<div className="grow-row">
				<button type="submit" className="btn pri" data-act="save-key">
					{t.guideSave}
				</button>
				<button type="button" className="btn" onClick={onBack}>
					{t.guideBack}
				</button>
			</div>
		</form>
	);
}
