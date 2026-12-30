import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { KisoExtension } from "@vincemakes/kiso-core";
import { kisoHome, readEnvironment } from "@vincemakes/kiso-runtime";
import { isSecretLocation } from "@vincemakes/kiso-secrets";
import { diskPath } from "@vincemakes/kiso-tools-node";
import type { ModelChoice, PermissionMode } from "./agent.js";
import { isProtected, Refusal, resolveInside } from "./files.js";
import type { Previews } from "./preview.js";
import type { Settings } from "./settings.js";
import type { TaskHub } from "./tasks.js";

/** What the desktop app's browser tool may ask of the Work it is made for (apps/desktop/src/browser/tool.ts). `kiso web` makes none. */
export interface BrowserWork {
	/** the folder's key and the Work's id: no two Works share it */
	readonly id: string;
	readonly tier: () => PermissionMode;
	/** The address of an HTML file of the folder on its preview server; throws, in words, for any other file. */
	readonly address: (path: string) => Promise<string>;
	/** the processes of the commands the Work runs now */
	readonly commands: () => readonly number[];
	readonly heed: (heard: (what: "ended" | "settled" | "over", pid?: number) => void) => void;
	/** A document the desktop's `computer` tool would open a copy of (ADR-0073): where the disk has it, through its links; refused in
	 *  the places the file tools never read; whether it is inside the folder or one the Work was given; and the Work's own folder for
	 *  its copies, which goes with the Work when it is deleted (not when it is archived). */
	readonly document: (path: string) => { readonly full: string; readonly inside: boolean; readonly copies: string } | { readonly refused: string };
	/** the model the Work's run uses now, read when asked: the `computer` tool fits its pictures to it */
	readonly model?: () => { readonly kind: string; readonly model: string };
}
export type BrowserFor = (work: BrowserWork) => KisoExtension;

/** The model a Work's run uses, as the desktop's tools read it: a profile's own kind and model, or the adapter's. */
const workModel = (m: ModelChoice): { readonly kind: string; readonly model: string } => (m.kind === "profile" ? m.profile : { kind: m.kind, model: m.model });
/** The desktop's tools for each Work of a folder (`key`): its Work, with the run's tier and model read when asked. */
export function desktopBrowser(browser: BrowserFor, key: string, workspace: string, dir: string, settings: Pick<Settings, "tierOf" | "model">, previews: Previews): (id: string, tasks: TaskHub) => KisoExtension {
	return (id, tasks) => browser(browserWork(`${key}/${id}`, id, workspace, dir, () => settings.tierOf(id), tasks, previews, () => workModel(settings.model({ sessionId: id, sessionsDir: dir }))));
}

/** A file as the model names it (relative, whole, or a file: address), relative to the folder, which may itself be named through a link. */
export function inFolder(workspace: string, path: string): string {
	const full = /^file:/i.test(path) ? fileURLToPath(path) : path;
	return !isAbsolute(full) ? full : relative(relative(workspace, full).startsWith("..") ? realpathSync(workspace) : workspace, full);
}

/** A path in `roots` (each through its links), or one of them. */
const within = (roots: readonly string[], full: string): boolean => roots.some((r) => existsSync(r) && ((root) => full === root || full.startsWith(root + sep))(realpathSync(r)));

export function browserWork(id: string, sessionId: string, workspace: string, dir: string, tier: () => PermissionMode, tasks: TaskHub, previews: Previews, model?: () => { readonly kind: string; readonly model: string }): BrowserWork {
	return {
		id,
		tier,
		...(model !== undefined ? { model } : {}),
		document: (path) => {
			if (!isAbsolute(path) || /[\0\r\n]/.test(path)) return { refused: "name the document by its whole path" };
			const full = diskPath(resolve(path));
			if (isProtected(full) || isSecretLocation(full, { home: homedir(), kisoHome: kisoHome(), separator: sep })) return { refused: "it is in a place Kiso never reads (keys, passwords, Kiso's own folder)" };
			return { full, inside: within([workspace, ...readEnvironment(dir, sessionId).added], full), copies: join(dir, `${sessionId}.files`, "copies") };
		},
		commands: () => tasks.commands(sessionId),
		heed: (heard) => tasks.heed(sessionId, heard),
		address: async (path) => {
			const real = resolveInside(realpathSync(workspace), inFolder(workspace, path));
			if (!/^\.html?$/i.test(extname(real))) throw new Refusal(400, "not an HTML file");
			// its own server for the folder's file: no page may frame it
			return previews.open(real, "127.0.0.1", "'none'");
		},
	};
}
