import { realpathSync } from "node:fs";
import { extname, isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { KisoExtension } from "@vincemakes/kiso-core";
import type { PermissionMode } from "./agent.js";
import { Refusal, resolveInside } from "./files.js";
import type { Previews } from "./preview.js";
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
	readonly heed: (heard: (what: "ended" | "over", pid?: number) => void) => void;
}
export type BrowserFor = (work: BrowserWork) => KisoExtension;

/** A file as the model names it (relative, whole, or a file: address), relative to the folder, which may itself be named through a link. */
export function inFolder(workspace: string, path: string): string {
	const full = /^file:/i.test(path) ? fileURLToPath(path) : path;
	return !isAbsolute(full) ? full : relative(relative(workspace, full).startsWith("..") ? realpathSync(workspace) : workspace, full);
}

export function browserWork(id: string, sessionId: string, workspace: string, tier: () => PermissionMode, tasks: TaskHub, previews: Previews): BrowserWork {
	return {
		id,
		tier,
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
