import type { IncomingMessage } from "node:http";
import { realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { canonicalPath, claimProjectDir, projectDirFor } from "@vincemakes/kiso-code/config";
import { atFiles, FOLDER_DOORS, folderDoors, SAFE_ID } from "./fs-routes.js";
import { attachable } from "./attached.js";
import { contextParts } from "./context.js";
import { changeMemory, memoryOf } from "./memory.js";
import { rename } from "./names.js";
import { forkWork } from "./fork.js";
import { answerCard, answerHeld, workLinks } from "./start-session-tool.js";
import { WORK_ACTS, workAct, type WorkAct } from "./works.js";
import { commit, gitRead, openPr, tryRun } from "./git.js";
import { kindOf, prOfUrl, type PrStates } from "./prs.js";
import { Refusal, resolveInside } from "./files.js";
import { artifactKind } from "./artifacts.js";
import { answers, framable, type Previews } from "./preview.js";
import { listDirs, validateFolder } from "./folders.js";
import type { PickFolder } from "./pick-folder.js";
import { folderInfo } from "./folder-info.js";
import { changeFolders, foldersOf, stopRoots } from "./work-folders.js";
import { environmentRows, openRow, workPrs } from "./environment.js";
import type { PrRow } from "../shared/git.js";

const PRS_SHOWN = 10, PRS_ALL = 50; // in the rail; in the sidebar's card
import type { History } from "./history.js";
import type { Notice, Presence } from "./approvals.js";
import type { ModelChoice } from "./agent.js";
import type { Settings } from "./settings.js";
import type { UpdateWatch } from "./update-check.js";
import type { Space } from "./space.js";
import type { SettingsPatch } from "../shared/settings.js";
import type { Device } from "../shared/devices.js";
import type { AskBridge } from "./ask-bridge.js";

/**
 * The page's own doors (everything under `/desk/`), behind the host's guard: settings, a Work's environment, the folder's tree
 * and files, the files `@` can name, task logs and stopping a task, the Context parts, a Work's name, the folder's memory notes, git's changes and, on the person's confirm, a commit and a pull request, which paths exist (the chips), the history, picking a folder, signing in with a key, the demo, and the page's presence. Each answers
 * `{ status, body }`; a body never holds a credential.
 */

export interface DeskContext {
	readonly home: string;
	readonly settings: Settings;
	readonly current: Space;
	readonly history: History;
	readonly spaceFor: (key: string) => Space | null;
	readonly setPresence: (p: Presence) => void;
	readonly notices: (seq: number) => { readonly seq: number; readonly notices: readonly Notice[] };
	readonly previews: Previews;
	readonly pickFolder: PickFolder;
	/** ADR-0062 § 10c: ask_user's waiting questions */
	readonly asks: AskBridge;
	readonly updates: UpdateWatch;
	/** `gh`'s last word on each pull request, asked sparingly */
	readonly prStates: PrStates;
	/** the browsers signed in to this host (auth.ts); the host cuts what a revoked one has open */
	readonly devices: { readonly list: (req: IncomingMessage) => readonly Device[]; readonly revoke: (id: string) => Promise<boolean> };
	/** with a remote address (ADR-0066): whether a request came through it, and a link that signs one device in there */
	readonly remote?: { readonly away: (req: IncomingMessage) => boolean; readonly pair: () => string };
	/** ADR-0074: the text a phone's pairing code carries; none where phones cannot pair */
	readonly phonePair?: () => string;
}

/** What only this computer's own pages may ask: a key typed in, a window or an app opened here, a preview served here. Against
 *  accidents: a signed-in device can ask the model for as much. */
const HERE_ONLY: ReadonlySet<string> = new Set(["/desk/login", "/desk/models", "/desk/pick-folder", "/desk/env-open", "/desk/output-open", "/desk/preview", "/desk/preview-close"]);
const NOT_AWAY = "only on the computer kiso runs on";

/** An answer: JSON, or bytes (an image) with their headers. */
export interface DeskAnswer {
	readonly status: number;
	readonly body: unknown;
	readonly headers?: Readonly<Record<string, string>>;
}

const json = (status: number, body: unknown): DeskAnswer => ({ status, body });
const BODY_CAP = 16 * 1024;
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
	let text = "";
	for await (const chunk of req) {
		text += chunk;
		if (text.length > BODY_CAP) throw new Refusal(413, "too large");
	}
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
	} catch {
		// fall through
	}
	throw new Refusal(400, "a JSON object is expected");
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export async function deskApi(ctx: DeskContext, req: IncomingMessage, url: URL): Promise<DeskAnswer> {
	const path = url.pathname;
	const where = url.searchParams.get("key");
	const space = where === null || where === "" ? ctx.current : ctx.spaceFor(where);
	const post = req.method === "POST";
	const away = ctx.remote?.away(req) === true;
	try {
		if (away && HERE_ONLY.has(path)) throw new Refusal(403, NOT_AWAY);
		if (path === "/desk/at-files") {
			if (space === null) return json(404, {});
			const session = url.searchParams.get("session") ?? "";
			return req.method === "GET" ? json(200, atFiles(space, SAFE_ID.test(session) && space.store.ids().includes(session) ? foldersOf(space, session).added.filter((a) => !a.missing).map((a) => a.path) : [], stopRoots())) : json(405, {});
		}
		if (path === "/desk/context") {
			if (space === null) return json(404, {});
			const session = url.searchParams.get("session") ?? undefined;
			let model: ModelChoice | null = null;
			try {
				model = ctx.settings.model(session === undefined ? undefined : { sessionId: session, sessionsDir: space.dir });
			} catch {
				// no model: the parts are still known, and the numbers are the default window's
			}
			return req.method === "GET" ? json(200, contextParts(space.workspace, ctx.settings.tierOf(session), model)) : json(405, {});
		}
		if (path === "/desk/git") {
			if (space === null) return json(404, {});
			return req.method === "GET" ? json(200, await gitRead(space.workspace, url.searchParams)) : json(405, {});
		}
		if (path === "/desk/prs") {
			// the pull requests a Work opened or was linked to, with the state `gh` last gave (asked in the background, never here)
			if (space === null) return json(404, {});
			const session = url.searchParams.get("session") ?? "";
			if (!SAFE_ID.test(session)) return json(404, {});
			if (!space.store.ids().includes(session)) return json(200, { prs: [], asking: false }); // a new Work has no log before its first request: none, not an error in the page's console
			const prs = workPrs(space, session, ctx.settings.marksOf(session).pr, ctx.settings.prLinksOf(session)).slice(0, url.searchParams.has("all") ? PRS_ALL : PRS_SHOWN), rows: PrRow[] = prs.map((pr) => {
				const info = ctx.prStates.infoOf(pr.url);
				return { number: pr.number, url: pr.url, repo: /github\.com\/([\w.-]+\/[\w.-]+)\//.exec(pr.url)?.[1] ?? "", kind: kindOf(info), ...info };
			});
			return json(200, { prs: rows, asking: ctx.prStates.asking(prs) });
		}
		if (path === "/desk/commit" || path === "/desk/pr") {
			if (!post) return json(405, {});
			if (space === null) return json(404, {});
			const body = await readJson(req);
			if (path === "/desk/commit") return json(200, await commit(space.workspace, str(body["message"]) ?? "", Array.isArray(body["paths"]) ? body["paths"].filter((p): p is string => typeof p === "string") : []));
			const pr = await openPr(space.workspace, str(body["title"]) ?? "", str(body["body"]) ?? "");
			const session = str(body["session"]) ?? "";
			if (SAFE_ID.test(session) && space.store.ids().includes(session)) ctx.settings.linkPr(session, pr);
			return json(200, pr);
		}
		if (path === "/desk/work-pr") {
			// link a Work to a pull request by its URL or its number in the folder's repository, or (pr: null) unlink it
			if (!post) return json(405, {});
			if (space === null) return json(404, {});
			const body = await readJson(req);
			const session = str(body["session"]) ?? "";
			if (!SAFE_ID.test(session) || !space.store.ids().includes(session)) return json(404, {});
			if (body["pr"] === null) return (ctx.settings.unlinkPr(session), json(200, { pr: null }));
			const asked = (str(body["pr"]) ?? "").trim().replace(/^#/, "");
			const pr = prOfUrl(asked) ?? (/^\d+$/.test(asked) ? prOfUrl((await tryRun(space.workspace, "gh", ["pr", "view", asked, "--json", "url", "--jq", ".url"], 8000)) ?? "") : null);
			if (pr === null) throw new Refusal(400, "give a pull request's GitHub URL, or its number in this folder's repository");
			ctx.settings.linkPr(session, pr);
			return json(200, { pr });
		}
		if (path === "/desk/work-folders") {
			// a Work's added folders: asked, or changed by path; refused in words (ADR-0058 Amendment 19)
			if (space === null) return json(404, {});
			const body = post ? await readJson(req) : {};
			const session = post ? (str(body["session"]) ?? "") : (url.searchParams.get("session") ?? "");
			if (!SAFE_ID.test(session) || !space.store.ids().includes(session)) return json(404, {});
			if (post) await changeFolders(space, session, str(body["add"]), str(body["remove"]));
			return json(200, foldersOf(space, session));
		}
		if (path === "/desk/memory") {
			// the repository's memory notes: listed, or (POST) one deleted or edited, by file name
			if (space === null) return json(404, {});
			if (!post && req.method !== "GET") return json(405, {});
			return json(200, post ? changeMemory(space.workspace, await readJson(req)) : memoryOf(space.workspace));
		}
		if (path === "/desk/rename") {
			if (!post) return json(405, {});
			if (space === null) return json(404, {});
			const body = await readJson(req);
			const session = str(body["session"]) ?? "";
			if (!SAFE_ID.test(session) || !space.store.ids().includes(session)) return json(404, {});
			return json(200, { name: rename(space.dir, session, str(body["name"]) ?? "") });
		}
		if (path === "/desk/fork") {
			if (!post) return json(405, {});
			if (space === null) return json(404, {});
			const body = await readJson(req);
			const session = str(body["session"]) ?? "";
			if (!SAFE_ID.test(session)) return json(404, {});
			const atSeq = typeof body["atSeq"] === "number" ? body["atSeq"] : undefined;
			return json(200, { id: forkWork(space, ctx.settings, session, atSeq).id });
		}
		if (path === "/desk/rewind") {
			if (!post || space === null) return json(post ? 404 : 405, {});
			const session = str((await readJson(req))["session"]) ?? "";
			if (!SAFE_ID.test(session) || !space.store.ids().includes(session)) return json(404, {});
			const content = await space.rewind(session);
			return content === null ? json(409, { error: "only the last line, when its run was stopped before it did anything" }) : json(200, { content });
		}
		if (path === "/desk/stall") {
			if (!post || space === null) return json(post ? 404 : 405, {});
			const body = await readJson(req);
			const choice = body["choice"] === "extend" ? "extend" : body["choice"] === "retry" ? "retry" : null;
			if (choice === null) return json(400, { error: "choice: retry or extend" });
			return space.answerStall(str(body["session"]) ?? "", choice) ? json(200, {}) : json(409, { error: "the Work's run is not waiting for an answer" });
		}
		if (path === "/desk/ask") {
			if (!post || space === null) return json(post ? 404 : 405, {});
			const body = await readJson(req);
			return ctx.asks.answer(str(body["session"]) ?? "", str(body["callId"]) ?? "", body["result"]) ? json(200, {}) : json(409, { error: "no such question is waiting" });
		}
		if (path === "/desk/held") {
			if (!post || space === null) return json(post ? 404 : 405, {});
			const body = await readJson(req);
			const session = str(body["session"]) ?? "";
			if (!SAFE_ID.test(session) || !space.store.ids().includes(session)) return json(404, {});
			const answer = await answerHeld(space, session, str(body["messageId"]) ?? "", str(body["action"]) ?? "");
			return json(answer.status, answer.body);
		}
		if (path === "/desk/session-card") {
			if (!post || space === null) return json(post ? 404 : 405, {});
			const body = await readJson(req);
			const session = str(body["session"]) ?? "";
			if (!SAFE_ID.test(session) || !space.store.ids().includes(session)) return json(404, {});
			const answer = await answerCard(space, ctx.settings, space.key, session, str(body["callId"]) ?? "", str(body["action"]) ?? "");
			return json(answer.status, answer.body);
		}
		if (path === "/desk/work") {
			if (!post) return json(405, {});
			if (space === null) return json(404, {});
			const body = await readJson(req);
			const session = str(body["session"]) ?? "";
			const act = str(body["act"]) ?? "";
			if (!SAFE_ID.test(session) || !WORK_ACTS.includes(act as WorkAct)) return json(404, {});
			await workAct(space, ctx.settings, session, act as WorkAct);
			return json(200, { ok: true });
		}
		if (path === "/desk/task-stop") {
			if (!post) return json(405, {});
			if (space === null) return json(404, {});
			const body = await readJson(req);
			const session = str(body["session"]) ?? "";
			const task = str(body["task"]) ?? "";
			if (!SAFE_ID.test(session) || !SAFE_ID.test(task) || !space.store.ids().includes(session)) return json(404, {});
			return json(200, { stopped: space.tasks.managerFor(session).stop(task, "person") });
		}
		// Send now while a step can be moved to the background (a command, a ready wait): the person's detach, nothing stopped
		if (path === "/desk/background") {
			if (!post) return json(405, {});
			const session = str((await readJson(req))["session"]) ?? "";
			if (space === null || !SAFE_ID.test(session) || !space.store.ids().includes(session)) return json(404, {});
			return json(200, { moved: space.tasks.managerFor(session).detachAll("person") });
		}
		// the folder's own doors: a tree, a file, a task's log, which paths exist, Open in and a saved copy (fs-routes.ts)
		if (FOLDER_DOORS.has(path)) return space === null ? json(404, {}) : await folderDoors(space, req, url, () => readJson(req));
		// an image block of a result, from the Work's log: its bytes, or an https address passed on
		const image = /^\/desk\/image\/([A-Za-z0-9._-]+)\/(\d+)\/(\d+|[kp]\d+)$/.exec(path);
		if (image !== null) {
			if (space === null || req.method !== "GET" || !space.store.ids().includes(image[1]!)) return json(404, {});
			const b = space.images.block(image[1]!, Number(image[2]), /^[kp]/.test(image[3]!) ? image[3]! : Number(image[3]));
			if (b === null) return json(404, {});
			return "url" in b ? { status: 302, body: null, headers: { location: b.url } } : { status: 200, body: b.bytes, headers: { "content-type": b.type, "x-content-type-options": "nosniff", "cache-control": "private, max-age=86400" } };
		}
		// a page, a pdf or media of the folder on its own preview server (preview.ts); the address it answers
		if (path === "/desk/preview" && post) {
			const body = await readJson(req);
			// the address a running task printed: may the page frame it? (a browser cannot tell a refused frame from a drawn one)
			if (typeof body["served"] === "string") return json(200, body["any"] === true ? { answers: await answers(body["served"]) } : { framable: await framable(body["served"]) });
			if (space === null) return json(404, {});
			const entry = resolveInside(realpathSync(space.workspace), String(body["path"] ?? ""), true);
			if (!statSync(entry).isFile() || artifactKind(entry) === undefined) throw new Refusal(400, "not a page, a document or media");
			const host = req.headers.host ?? "";
			return json(200, { url: await ctx.previews.open(entry, host, `http://${host}`, body["thumb"] === true) });
		}
		if (path === "/desk/preview-close" && post) {
			ctx.previews.close(String((await readJson(req))["url"] ?? ""));
			return json(200, { ok: true });
		}
		// the line the person may send next after the run that ended at `seq` (asked once, after that run; "" for none)
		if (path === "/desk/followup") {
			if (space === null) return json(404, {});
			if (req.method !== "GET") return json(405, {});
			const session = url.searchParams.get("session") ?? "";
			const seq = Number(url.searchParams.get("seq"));
			if (!space.store.ids().includes(session) || !Number.isInteger(seq)) return json(404, {});
			return json(200, { line: await space.followUp(session, seq) });
		}
		if (path === "/desk/env") {
			if (space === null) return json(404, {});
			if (req.method !== "GET") return json(405, {});
			const session = url.searchParams.get("session") ?? undefined;
			const fork = session === undefined ? undefined : ctx.settings.forkOf(session);
			const rows = session !== undefined && SAFE_ID.test(session) && space.store.ids().includes(session) ? { rows: environmentRows(space, session, ctx.settings.marksOf(session).pr) } : {};
			const links = session !== undefined && SAFE_ID.test(session) ? workLinks(space, session) : {};
			return json(200, { ...folderInfo(space.workspace, ctx.settings.tierOf(session)), ...rows, ...links, ...(fork === undefined ? {} : { fork: { parent: fork.parent, title: fork.title, at: fork.at } }) });
		}
		if (path === "/desk/env-open" && post) {
			if (space === null) return json(404, {});
			const body = await readJson(req);
			const session = str(body["session"]) ?? "";
			if (!SAFE_ID.test(session) || !space.store.ids().includes(session)) return json(404, {});
			await openRow(space, session, ctx.settings.marksOf(session).pr, Number(body["index"]), str(body["door"]) ?? "", str(body["path"]) ?? "");
			return json(200, {});
		}
		if (path === "/desk/history") return req.method === "GET" ? json(200, await ctx.history.snapshot({ key: ctx.current.key, dir: ctx.current.dir }, url.searchParams.get("fresh") ?? undefined)) : json(405, {});
		// kiso web's check for a newer release of itself: what it knows, closing the pill for a release, the Settings switch, Check now, a look
		if (path === "/desk/update") {
			if (post) {
				const body = await readJson(req);
				if (typeof body["enabled"] === "boolean") ctx.settings.setUpdateCheck(body["enabled"]);
				if (typeof body["hide"] === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(body["hide"])) ctx.settings.hideUpdate(body["hide"]);
				if (body["check"] === true) return json(200, await ctx.updates.check(true));
				if (body["look"] === true) return json(200, await ctx.updates.look());
			} else if (req.method !== "GET") return json(405, {});
			return json(200, ctx.updates.state());
		}
		if (path === "/desk/settings") {
			let session = url.searchParams.get("session") ?? undefined;
			if (post) {
				const patch = (await readJson(req)) as SettingsPatch;
				// a patch for one Work is answered with that Work's settings
				session ??= patch.session;
				const before = patch.session === undefined ? undefined : ctx.settings.workOf(patch.session);
				const work = ctx.settings.apply(patch);
				// a Work's model changed: rebuild it from its log so its next run uses it (a run in flight keeps its model; the rebuild waits for it to settle)
				if (work !== null && space !== null && space.opened().has(work)) {
					try {
						await space.reopen(work);
					} catch (e) {
						ctx.settings.restoreWork(work, before);
						return json(409, { message: e instanceof Error ? e.message : String(e) });
					}
				}
			} else if (req.method !== "GET") return json(405, {});
			return json(200, ctx.settings.snapshot(session));
		}
		if (path === "/desk/folder" && post) {
			const workspace = validateFolder((await readJson(req))["path"]);
			const dir = projectDirFor(ctx.home, workspace);
			claimProjectDir(dir, workspace);
			ctx.settings.addRecent(workspace);
			ctx.settings.write({ lastFolder: workspace });
			const opened = ctx.spaceFor(basename(dir));
			return opened === null ? json(500, {}) : json(200, { key: opened.key, folder: basename(workspace) });
		}
		if (path === "/desk/pick-folder" && post) {
			const picked = await ctx.pickFolder();
			return json(200, picked === null ? { cancelled: true } : { path: picked });
		}
		if (path === "/desk/attachable" && post) {
			if (away) throw new Refusal(403, NOT_AWAY);
			attachable((await readJson(req))["path"]);
			return json(200, {});
		}
		if (path === "/desk/recent" && req.method === "GET") {
			const rows = ctx.settings.recents().flatMap((p) => {
				try {
					const real = validateFolder(p);
					return [{ folder: basename(real), path: real, key: basename(projectDirFor(ctx.home, canonicalPath(real))) }];
				} catch {
					return [];
				}
			});
			return json(200, { recent: rows });
		}
		if (path === "/desk/devices") {
			const body = post ? await readJson(req) : {};
			if (body["pair"] === true && ctx.remote !== undefined) {
				if (away) throw new Refusal(403, NOT_AWAY);
				return json(200, { link: ctx.remote.pair() });
			}
			if (body["phone"] === true && ctx.phonePair !== undefined && !away) return json(200, { pair: ctx.phonePair() });
			if (post && !(await ctx.devices.revoke(str(body["revoke"]) ?? ""))) return json(404, { error: "no such sign-in" });
			return json(200, { devices: ctx.devices.list(req), ...(ctx.remote !== undefined && !away ? { pairs: true } : {}), ...(ctx.phonePair !== undefined && !away ? { phones: true } : {}) });
		}
		if (path === "/desk/login" && post) {
			const b = await readJson(req);
			ctx.settings.saveKey(str(b["profile"]) ?? "", b["key"]);
			return json(200, { ok: true });
		}
		if (path === "/desk/models" && post) return json(200, await ctx.settings.models(await readJson(req))); // the in-app model setup (model-setup.ts)
		if (path === "/desk/demo" && post) {
			await ctx.settings.startDemo();
			return json(200, { ok: true });
		}
		if (path === "/desk/notices" && req.method === "GET") return json(200, ctx.notices(Number(url.searchParams.get("after") ?? "0") || 0));
		if (path === "/desk/dirs" && req.method === "GET") return json(200, listDirs(url.searchParams.get("root"), url.searchParams.get("path") ?? ""));
		if (path === "/desk/presence" && post) {
			const b = await readJson(req), key = str(b["key"]) ?? "", session = str(b["session"]) ?? "";
			ctx.setPresence({ key: key === "" ? ctx.current.key : key, session, focused: b["focused"] === true, at: Date.now() });
			const read = b["open"] === true && ctx.settings.marksOf(session).unread === true && (ctx.settings.mark(session, "unread", false), true); // opened by the person: an unread Work is read, focus or not
			return json(200, { ok: true, ...(read ? { read } : {}) });
		}
		return json(404, {});
	} catch (error) {
		if (error instanceof Refusal) return json(error.status, { code: "refused", message: error.message });
		return json(500, { code: "internal", message: "failed" });
	}
}
