import { useEffect, useState, type ReactNode } from "react";
import type { EnvReply } from "../../shared/settings.js";
import { t } from "../i18n/index.js";
import { fetchRecent } from "../state/desk.js";
import { askFolder } from "../state/folders.js";
import { isPhone } from "../state/phone.js";
import { I } from "../stream/Icons.js";
import { Menu, Row } from "../stream/Menu.js";

interface Props {
	readonly env: EnvReply | null;
	/** a folder chosen, or from the recent list */
	readonly onOpen: (path: string) => void;
}

/** Under the input box: the folder this Work runs in, and the menu to choose another. The tier is the composer's own pill. */
export function Tray({ env, onOpen }: Props): ReactNode {
	const [recent, setRecent] = useState<readonly { readonly folder: string; readonly path: string }[]>([]);
	// read ahead, and again each time the menu opens
	const read = (): void => void fetchRecent().then((r) => setRecent(r.recent.slice(0, 6)), () => undefined);
	useEffect(read, []);
	return (
		<Menu
			act="folder"
			title={isPhone() ? t.folderTip : `${t.folderTip} (\u2318K)`}
			view={recent.length}
			onOpen={read}
			label={
				<>
					<I.folder />
					<span data-field="folder">{env?.folder ?? ""}</span>
				</>
			}
		>
			{(close) => (
				<>
					{recent.map((r) => (
						<Row key={r.path} icon={<I.folder />} name={r.folder} on={r.path === env?.root} title={r.path} data-recent={r.path} onPick={() => (close(), onOpen(r.path))} />
					))}
					{recent.length > 0 ? <div className="sep" /> : null}
					{/* the menu closes on the click; the picker, or the page's own browser, is the answer */}
					<Row icon={<I.plus />} name={t.folderChoose} data-act="pick" onPick={() => (close(), void askFolder(false).then((path) => path !== null && onOpen(path)))} />
				</>
			)}
		</Menu>
	);
}
