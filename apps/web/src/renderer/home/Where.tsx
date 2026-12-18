import type { ReactNode } from "react";
import type { EnvReply } from "../../shared/settings.js";
import { t } from "../i18n/index.js";
import { openRow } from "../state/desk.js";
import { I } from "../stream/Icons.js";
import { Menu, Row } from "../stream/Menu.js";
import { Tray } from "./Tray.js";

const copy = (text: string): void => void navigator.clipboard?.writeText(text).catch(() => undefined);

interface Props {
	readonly env: EnvReply | null;
	/** on home: a folder chosen, or from the recent list. A Work's folder does not change: its menu shows and copies it */
	readonly onOpen?: (path: string) => void;
	readonly at?: { readonly key: string | null; readonly session: string };
}

/**
 * The left of the row under the box (owner 2026-12-18): the folder, where the Work runs and its branch. Where it runs is "Local" with
 * nothing to choose until there is somewhere else a Work can run; the branch is not there outside a git repository. Its menu copies it,
 * as the Environment card's branch row does.
 */
export function Where({ env, onOpen, at }: Props): ReactNode {
	const branch = env?.branch ?? null;
	const reveal = at !== undefined && env !== null && (env.rows?.doors.includes("reveal") ?? false);
	return (
		<>
			{onOpen !== undefined ? (
				<Tray env={env} onOpen={onOpen} />
			) : (
				<Menu act="folder" title={env?.root ?? ""} label={<><I.folder /><span data-field="folder">{env?.folder ?? ""}</span></>}>
					{(close) => (
						<>
							{reveal ? <Row icon={<I.folder />} name={t.envReveal} onPick={() => (close(), void openRow(at.key, at.session, 0, "reveal", env.root))} /> : null}
							<Row name={t.envCopyPath} onPick={() => (close(), copy(env?.root ?? ""))} />
						</>
					)}
				</Menu>
			)}
			<span className="cpill where" title={t.whereLocalTip} data-field="where">
				<I.computer />
				<span>{t.whereLocal}</span>
			</span>
			{branch === null ? null : (
				<Menu act="branch" title={branch} label={<><I.branch /><span className="mono" data-field="branch">{branch}</span></>}>
					{(close) => <Row name={t.envCopyBranch} onPick={() => (close(), copy(branch))} />}
				</Menu>
			)}
		</>
	);
}
