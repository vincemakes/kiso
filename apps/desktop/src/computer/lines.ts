import { randomBytes } from "node:crypto";
import { plain } from "@vincemakes/kiso-browser/main";
import type { Row } from "./risk.js";

/** What the model reads of the `computer` tool in main's own words (ADR-0073): why an app is refused, and the lines of a look. */

export const REFUSED: Readonly<Record<string, string>> = { kiso: "it is Kiso", developer_tools: "it runs code", browser: "it is a web browser, and the model has `browser`", system: "it changes the Mac's settings", secrets: "it holds passwords or money", unsigned: "nobody we can name signed it", adhoc_not_asked: "it is signed ad hoc" };
/** the line an ad hoc app's card adds (the owner's words, 2026-12-29), and what the model reads after a no, or of a new build */
export const ADHOC_LINE = "This app has no developer signature, so macOS can't tell who made it. Allow it only if you built it or trust it.";
export const adhocNo = (app: string): string => `The person did not allow ${app}, which has no developer signature. Do not ask for it again in this conversation: go on without it, or say so in your answer.`;
export const rebuilt = (app: string): string => `Nothing was done: ${app} is not the build the person allowed (it was rebuilt or replaced since). Open it again, and the person is asked again.`;
export const away = (app: string): string => `Nothing was done: ${app} is not allowed yet, and only a person at this Mac can allow it. Nobody is at it now, or the run is followed from elsewhere: do it another way, or ask the person to allow ${app} at the Mac.`;
/** a page whose window the helper could not number: no bar on it, so no Stop or Take over there (the owner's words, 2026-12-30) */
export const unmarked = (app: string): string => `Nothing was done: Kiso cannot mark this window of ${app} as in use, so the person could not see or stop a step there. Kiso only looks at it; say so to the person.`;
/** `open` with a file whose window does not show Kiso's copy, and typing there (the owner's words, 2026-12-30) */
export const notCopy = (app: string): string => `Nothing was done: ${app} did not show Kiso's copy in a window Kiso can tell apart, and the one it shows may be the person's own document. Ask the person to quit ${app} and try again, or to do this step themselves.`;
export const notCopyHere = (app: string): string => `Nothing was done: Kiso cannot tell whether this window of ${app} shows its copy or the person's own document, so it does not type there. Look again once; if it is still so, ask the person to do this step.`;

/** `open` of an app that shows no window (the owner's words, 2026-12-30) */
export const noWindow = (app: string): string => `Nothing was done: ${app} shows no window Kiso can use. Open one with \`file\`, or ask the person to open its window.`;
/** a look at a window the helper finds out of view (its `hidden`; the owner's words, 2026-12-31) */
export const HIDDEN = "This window is out of view (minimised, covered, hidden or on another desktop), and the app may not have redrawn it: the outline can miss controls, and the picture can be old. If something you need is missing, ask the person to bring the window into view.";
/** a name an app gives itself, or the model gives it: one line, 60 characters at most */
export const named = (name: string): string => plain(name, 60) ?? "the app";
/** What an app shows, between marks it cannot know beforehand; a mark in its own text is broken up. */
export function marked(app: string, lines: readonly string[]): string {
	const id = randomBytes(3).toString("hex");
	return [`<<app ${id} ${app}>>`, ...lines.map((l) => l.replace(/<<(\/?)\s*app/gi, "< <$1app")), `<</app ${id}>>`].join("\n");
}
export const line = (r: Row): string => `e${r.element_index} ${r.role.replace(/^AX/, "").toLowerCase()} ${JSON.stringify(r.label)}${r.password ? " (password)" : r.value !== "" ? ` = ${JSON.stringify(r.value)}${r.value_cut === true ? ` (cut: ${r.value_length} characters)` : ""}` : ""}${r.enabled ? "" : " (off)"}`;
