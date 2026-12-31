import type { DirsReply, ViewerReply } from "../../shared/files.js";
import type { ContextParts, ModelOpReply, SettingsPatch, SettingsReply } from "../../shared/settings.js";
import type { DiffReply, GitReply, PrRow } from "../../shared/git.js";
import type { MemoryReply } from "../../shared/memory.js";
import { t } from "../i18n/index.js";
import { said } from "./said.js";

/** The page's calls to the host's own doors (`/desk/...`); the session cookie goes with each, the page adds nothing. */

/** A Work a notification points at (and the approval in it, if it is one). */
export interface OpenWork {
	readonly key: string;
	readonly sessionId: string;
	readonly decisionId?: string;
}

export class Refusal extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

async function call<T>(path: string, body?: unknown): Promise<T> {
	const response = await fetch(path, { method: body === undefined ? "GET" : "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch(() => Promise.reject(new Error(t.cantReachNow)));
	const answer = (await response.json().catch(() => ({}))) as { message?: string };
	if (!response.ok) throw new Refusal(response.status, said(response.status, answer.message));
	return answer as T;
}

/** Kiso for iPhone only: a ticket its own viewer reads a page, a PDF or a video with (ADR-0074 § 9). */
export const askViewer = (key: string | null, path: string): Promise<ViewerReply> => call("/desk/device-viewer", { key, path });
/** One folder of the folder browser (root null: the home folder). */
export const fetchDirs = (root: string | null, path: string): Promise<DirsReply> => call(`/desk/dirs?${new URLSearchParams({ ...(root === null ? {} : { root }), path }).toString()}`);

export const chooseFolder = (path: string): Promise<{ readonly key: string; readonly folder: string }> => call("/desk/folder", { path });
/** The system's own folder picker, on this computer: a path, or cancelled; a refusal (no picker here) sends the page to its own browser. */
export const pickFolder = (): Promise<{ readonly path?: string; readonly cancelled?: true }> => call("/desk/pick-folder", {});
/** Whether a file may be attached by its path; a refusal says in words why not. */
export const askAttachable = (path: string): Promise<unknown> => call("/desk/attachable", { path });
export const fetchRecent = (): Promise<{ readonly recent: readonly { readonly folder: string; readonly path: string; readonly key: string }[] }> => call("/desk/recent");
export const fetchSettings = (session?: string): Promise<SettingsReply> => call(`/desk/settings${session === undefined ? "" : `?session=${encodeURIComponent(session)}`}`);
/** `key`: the folder the Work is in, so a Work's model change rebuilds it in its own space. */
export const saveSettings = (patch: SettingsPatch, key: string | null = null): Promise<SettingsReply> => call(`/desk/settings${key === null ? "" : `?key=${encodeURIComponent(key)}`}`, patch);
const withKey = (path: string, key: string | null, more: Record<string, string> = {}): string => {
	const q = new URLSearchParams({ ...(key === null ? {} : { key }), ...more }).toString();
	return q === "" ? path : `${path}?${q}`;
};
/** The rail's Changes from git; `draft`: the pull request dialog's starting title and body. */
export const fetchGit = (key: string | null): Promise<GitReply> => call(withKey("/desk/git", key));
/** One changed file's lines, in the whole branch or since the last commit; `whole`: the unchanged ones too. */
export const fetchDiff = (key: string | null, path: string, scope: string, whole = false): Promise<DiffReply> => call(withKey("/desk/git", key, { diff: path, scope, ...(whole ? { whole: "1" } : {}) }));
/** The pull requests a Work opened or was linked to, with the state `gh` last gave (`asking`: it is still answering); `all`: past the rail's ten. */
export const fetchPrs = (key: string | null, session: string, all = false): Promise<{ readonly prs: readonly PrRow[]; readonly asking: boolean }> => call(withKey("/desk/prs", key, { session, ...(all ? { all: "1" } : {}) }));
export const fetchPrDraft = (key: string | null): Promise<{ readonly title: string; readonly body: string }> => call(withKey("/desk/git", key, { draft: "1" }));
/** On the person's confirm only: commit the ticked files; push and open the pull request. */
export const postCommit = (key: string | null, message: string, paths: readonly string[]): Promise<{ readonly sha: string }> => call(withKey("/desk/commit", key), { message, paths });
export const postPr = (key: string | null, title: string, body: string, session: string): Promise<{ readonly number: number; readonly url: string }> => call(withKey("/desk/pr", key), { title, body, session });
/** Link a Work to a pull request (its URL or number), or unlink it (null). */
export const linkPr = (key: string | null, session: string, pr: string | null): Promise<unknown> => call(withKey("/desk/work-pr", key), { session, pr });
/** Name a Work (empty clears the name, back to its first-request title); the answer is the name kept. */
export const renameWork = (key: string | null, session: string, name: string): Promise<{ readonly name: string | null }> => call(withKey("/desk/rename", key), { session, name });
/** The memory notes of the folder's repository; on the person's word one is deleted, or saved as edited (the host refuses in words). */
export const fetchMemory = (key: string | null): Promise<MemoryReply> => call(withKey("/desk/memory", key));
export const changeMemory = (key: string | null, body: { readonly forget: string } | { readonly save: string; readonly text: string; readonly was: string }): Promise<MemoryReply> => call(withKey("/desk/memory", key), body);
/** What a Work's requests always carry (bytes), and its compaction sizes. */
export const fetchContext = (key: string | null, session: string): Promise<ContextParts> => call(withKey("/desk/context", key, { session }));
/** The files `@` can name in a Work's folder (git's list, else a bounded walk). */
export const fetchAtFiles = (key: string | null, session?: string): Promise<{ readonly files: readonly string[]; readonly truncated: boolean }> => call(`/desk/at-files?${new URLSearchParams({ ...(key === null ? {} : { key }), ...(session === undefined ? {} : { session }) }).toString()}`);
/** The model setup (`POST /desk/models`): add a model (tested first unless `anyway`), change a profile's key, or remove one. */
export const modelOp = (body: Readonly<Record<string, unknown>>): Promise<ModelOpReply> => call("/desk/models", body);
/** Stop one background task of a Work (the rail's stop): the task manager's own stop, as `/tasks` does in the terminal. */
/** Moves what can go to the background (a running command, a ready wait) there; the ids moved. An older host answers 404. */
export const background = (key: string | null, session: string): Promise<{ readonly moved: readonly string[] }> => call(`/desk/background${key === null ? "" : `?key=${encodeURIComponent(key)}`}`, { session });
export const stopTask = (key: string | null, session: string, task: string): Promise<{ readonly stopped: boolean }> => call(`/desk/task-stop${key === null ? "" : `?key=${encodeURIComponent(key)}`}`, { session, task });
/** Fork a Work at the end of one of its runs; the answer is the new Work's id (the host refuses in words: a seq not at a run's end, a verdict still owed). */
export const forkWork = (key: string | null, session: string, atSeq?: number): Promise<{ readonly id: string }> => call(withKey("/desk/fork", key), { session, ...(atSeq === undefined ? {} : { atSeq }) });
/** Pin, archive or delete a Work (the sidebar's menu); a refusal comes back in words. */
export const actOnWork = (key: string | null, session: string, act: string): Promise<{ readonly ok: true }> => call(withKey("/desk/work", key), { session, act });
export const startDemo = (): Promise<{ readonly ok: true }> => call("/desk/demo", {});
/** `open`: the person has just opened this Work, which reads it (focus or not); `read` in the answer: it had finished unread */
export const sendPresence = (key: string | null, session: string, focused: boolean, open = false): Promise<{ readonly read?: true }> => call("/desk/presence", { key: key ?? "", session, focused, open });

/** A Work's added folders: add or remove one (a refusal comes back in words); the Environment rows are read again after. */
export const changeWorkFolders = (key: string | null, session: string, change: { readonly add: string } | { readonly remove: string }): Promise<{ readonly added: readonly { readonly path: string }[] }> => call(withKey("/desk/work-folders", key), { session, ...change });
/** Show a row's folder in Finder or open it in a terminal: the host recomputes the row from its index; the path is sent only to be compared with it. `key`: the folder the Work is in. */
export const openRow = (key: string | null, session: string, index: number, door: "reveal" | "terminal", path: string): Promise<unknown> => call(withKey("/desk/env-open", key), { session, index, door, path });
/** Open in: a file of the folder in the Mac's default app, or shown in Finder; the host judges the path and the kind (main/output-doors.ts). */
export const openOutput = (key: string | null, path: string, door: "open" | "reveal"): Promise<unknown> => call(withKey("/desk/output-open", key), { path, door });
