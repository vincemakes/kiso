import { Fragment, type ReactNode } from "react";
import { t } from "../i18n/index.js";
import type { GitReply } from "../../shared/git.js";
import type { State } from "../state/model.js";
import type { What } from "../state/sides.js";
import { I } from "../stream/Icons.js";
import { Menu } from "../stream/Menu.js";
import { entriesOf, EntryRow } from "./entries.js";

interface Props {
	readonly state: State;
	readonly root: string | null;
	readonly git: GitReply | null;
	readonly onOpen: (what: What) => void;
}

/** The tab strip's "+": a menu of the ways the right side opens (panels/entries.tsx), the same as its start page's; a line, then what the
 *  run left. The keys, Esc, a press outside and, on a phone, the sheet are the one menu's (stream/Menu.tsx). */
export function PlusMenu({ state, root, git, onOpen }: Props): ReactNode {
	const entries = entriesOf({ state, root, git });
	return (
		<Menu act="tab-new" className="sbtn" label={<I.plus />} title={t.side.newTab}>
			{(close) => (
				<>
					{entries.map((e, i) => (
						<Fragment key={e.act}>
							{e.after === true && entries[i - 1]?.after !== true ? <hr className="cm-sep" /> : null}
							<EntryRow e={e} className="cm-i" onPick={() => (close(), onOpen(e.what))} />
						</Fragment>
					))}
				</>
			)}
		</Menu>
	);
}
