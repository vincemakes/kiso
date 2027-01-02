import { useContext, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { clock, fmt, t } from "../i18n/index.js";
import { editDiff, linesOf } from "../state/diff.js";
import { delta, pretty } from "../state/groups.js";
import { statusOf, titleOf } from "../state/taskname.js";
import type { Step as StepItem } from "../state/model.js";
import type { TaskRow } from "../../shared/frames.js";
import { Busy } from "./Busy.js";
import { Chevron, toolIcon } from "./Icons.js";
import { artifactsOf, InPlace, Thumbs } from "./Artifacts.js";
import { Chip, WorkContext } from "./links.js";
import { useNamed } from "../state/kisopages.js";
import { appNamed, personHas, useApps, useBeside } from "../state/computer.js";
import { useNow } from "./useNow.js";
import { useRelative } from "./root.js";
import { useResized } from "./useResized.js";

const MAX_LINES = 8;
/** The one sentence the runtime adds to a failed call for the model (packages/runtime/src/run.ts, the kernel's loop): the quiet row leaves it out. */
const NOTE = "\n[non-idempotent tool failed — its side effects may have partially applied; verify before retrying]";

/** What the step acted on: the file, the command's first line, the pattern; a page's entry by the name the desktop's main read for the
 *  call (`named`, state/kisopages.ts), never by its id: unknown, it is left out. */
export function objectOf(step: StepItem, named?: string): string {
	const i = step.input ?? {};
	const pick = (k: string): string => (typeof i[k] === "string" ? (i[k] as string) : "");
	if (step.name === "shell") return pick("command").split("\n")[0]!;
	// what `type` puts in a field is never shown: it may be a password
	if (step.name === "browser") return pick("action") === "press" ? pick("key") : /^e\d+$/.test(pick("target")) ? (named ?? "") : pick("target") || pick("expression").split("\n")[0]!;
	if (step.name === "computer") return ((a) => (a === "open" ? pick("app") : a === "press" ? pick("key") : a === "menu" && Array.isArray(i["path"]) ? i["path"].join(" › ") : /^e\d+$/.test(pick("target")) ? (named ?? "") : ""))(pick("action"));
	if (step.name === "search_text") return pick("pattern");
	if (step.name === "task_stop") return step.subject ?? pick("id");
	if (step.name === "list_sessions") return pick("query");
	if (step.name === "read_skill") return pick("name");
	const first = (key: string, field: string): string => { const a = i[key]; const o = Array.isArray(a) ? (a[0] as Record<string, unknown> | undefined) : undefined; return typeof o?.[field] === "string" ? (o[field] as string) : ""; };
	if (step.name === "ask_user") return first("questions", "question");
	if (step.name === "delegate") return first("tasks", "task");
	return pick("path") || (step.name === "list_dir" ? "." : "");
}

/** A shell call the model described: its description, as written. */
export const described = (step: StepItem): string | null => (step.name === "shell" && typeof step.input?.["description"] === "string" && step.input["description"].trim() !== "" ? titleOf("", step.input["description"]) : null);

/** A step's key in the verb lists: the browser's and the app tool's by their action. */
const wordOf = (step: StepItem): string => (step.name === "browser" || step.name === "computer" ? `${step.name}_${String(step.input?.["action"] ?? "look")}` : step.name);
/** The quiet form's verb (`words`: t.doing while it runs, t.done after); a write that created its file is a creation. */
export const verbIn = (step: StepItem, words: Readonly<Record<string, string>>): string => words[step.name === "write_file" && step.output?.created === true ? "create_file" : wordOf(step)] ?? words["*"]!.replace("{tool}", pretty(step.name));

/** The quiet form's live line for a step: its description, else its verb and object (a file by its name). */
export function doing(step: StepItem, rel: (p: string) => string, named?: string): string {
	const o = rel(objectOf(step, named));
	return described(step) ?? `${verbIn(step, t.doing)} ${typeof step.input?.["path"] === "string" ? o.split("/").pop() : o}`.trim();
}

/** Enter or space on a row that opens, as a click. */
const pressed = (f: () => void) => (e: KeyboardEvent): void => void ((e.key === "Enter" || e.key === " ") && (e.preventDefault(), f()));

/** The quiet form's one row for reads that stand together and all succeeded: the files by name; opened, a row for each (`children`). */
export function Reads({ steps, shown, onShow, children }: { readonly steps: readonly StepItem[]; readonly shown: boolean; readonly onShow: () => void; readonly children: ReactNode }): ReactNode {
	const rel = useRelative();
	return (
		<div className={`step done${shown ? " shown" : ""}`} data-kind="reads" data-shown={shown}>
			<div className="s-row click" role="button" tabIndex={0} aria-expanded={shown} onClick={onShow} onKeyDown={pressed(onShow)}>
				<span className="s-ic">{toolIcon("read_file")}</span>
				<span className="s-verb">{t.done["read_file"]}</span>
				<span className="s-name">{steps.map((x) => rel(objectOf(x)).split("/").pop()).join(", ")}</span>
				<Chevron />
			</div>
			{shown ? <div className="s-in">{children}</div> : null}
		</div>
	);
}

/** The lines to show under a step, each marked: unchanged, added or removed. */
export function outputLines(step: StepItem): { text: string; mark: "" | "a" | "d" }[] {
	if (step.name === "edit_file") {
		const diff = editDiff(step.input);
		if (diff.length > 0) return diff.map((l) => ({ text: `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "} ${l.text}`, mark: l.kind === "add" ? "a" : l.kind === "del" ? "d" : "" }));
	}
	if (step.name === "write_file" && typeof step.input?.["content"] === "string") return linesOf(step.input["content"] as string).map((l) => ({ text: `+ ${l}`, mark: "a" as const }));
	// an image block stands in the text as "[image]": the picture itself is shown instead
	return (step.output?.head ?? []).filter((l) => !/^\[rev:[0-9a-f]+\]$/.test(l) && !(l === "[image]" && step.output?.artifacts !== undefined)).map((text) => ({ text, mark: "" as const }));
}

/** Changed lines, only where exact (`+N −N`); "modified" where a count would be a guess. */
export function Delta({ d }: { readonly d: ReturnType<typeof delta> }): ReactNode {
	if (d === null) return null;
	if (d === "modified") return <span className="delta mod" data-field="delta">{t.deltaModified}</span>;
	return (
		<span className="delta" data-field="delta">
			<Lines {...d} />
		</span>
	);
}

/** Lines added and removed, the same everywhere; a count of zero is not shown (both zero: nothing is). */
export function Lines({ added, removed }: { readonly added: number; readonly removed: number }): ReactNode {
	return (
		<>
			{added > 0 ? <em className="plus">+{added}</em> : null}
			{added > 0 && removed > 0 ? " " : null}
			{removed > 0 ? <em className="minus">−{removed}</em> : null}
		</>
	);
}

/**
 * `frozen`: the run was cut off with the host, so nothing here is moving. A row that made images has a chevron and opens them in
 * place (`shown`, kept by its group); a write or an edit of a file in the folder names it with its chip. `quiet`: a row of the quiet
 * form, its verb in the past, a time only from 1 s, its output only once opened (any row with something to show opens).
 */
export function Step({ step, task, frozen = false, shown = false, onShow, quiet = false }: { readonly step: StepItem; readonly task: TaskRow | undefined; readonly frozen?: boolean; readonly shown?: boolean; readonly onShow?: () => void; readonly quiet?: boolean }): ReactNode {
	const running = !frozen && (step.status === "running" || step.status === "calling" || step.status === "waiting");
	const now = useNow(running || (task !== undefined && task.endedAt === null));
	const began = step.startedAt ?? now;
	const ms = step.endedAt !== null && step.startedAt !== null ? step.endedAt - step.startedAt : now - began;
	// ADR-0062 § 10c.1: a question another session's message ended: one line, not the shape it returned
	const replaced = step.name === "ask_user" && step.status === "done" && (step.output?.head ?? []).join("").includes('"replaced":true');
	// nor the answer of a look at a page: its card says it (PageCard.tsx)
	const said = !replaced && step.output?.look === undefined;
	const all = said ? outputLines(step) : [];
	const lines = all.slice(0, MAX_LINES);
	// lines the row leaves out on purpose (a revision tag, an image's stand-in) are not counted as more to see
	const total = step.name === "edit_file" || step.name === "write_file" ? all.length : (step.output?.lines ?? all.length) - ((step.output?.head.length ?? 0) - all.length);
	const more = said ? Math.max(0, total - lines.length) : 0;
	const rel = useRelative();
	// a line that runs past the edge: the edge fades
	const box = useRef<HTMLDivElement>(null);
	const [wide, setWide] = useState(false);
	useResized(box, (el) => setWide(el.scrollWidth > el.clientWidth + 1), true, [lines.length, step.status]);
	const images = artifactsOf(step).some((a) => a.kind === "image");
	const work = useContext(WorkContext), apps = useApps(work), app = appNamed(apps, step.name === "computer" ? step.callId : undefined), beside = useBeside().on;
	// while the person has the app, nothing is being done in it: the row says Kiso waits for them, with no time going on
	const waiting = personHas(apps, step);
	const page = useNamed(work, step.name === "browser" ? step.callId : undefined);
	const object = rel(objectOf(step, (app ?? page)?.name));
	const chip = step.status === "done" && (step.name === "write_file" || step.name === "edit_file") && !object.startsWith("/") && !object.startsWith("..");
	// a shell call the model named (its `description`): the name, the command on hover and in the output below
	const named = described(step);
	const out = lines.length > 0 && step.taskId === null && step.status !== "failed" && step.status !== "interrupted";
	const opens = images || (quiet && out);
	return (
		<div className={`step ${step.status}${shown ? " shown" : ""}`} data-kind="step" data-tool={step.name} data-shown={opens ? shown : undefined}>
			<div className={`s-row${opens ? " click" : ""}`} onClick={opens ? (e) => (e.target as Element).closest("[data-chip]") ?? onShow?.() : undefined} {...(quiet && opens ? { role: "button", tabIndex: 0, "aria-expanded": shown, onKeyDown: pressed(() => onShow?.()) } : {})}>
				<span className="s-ic">{running ? <Busy seed={step.id} /> : toolIcon(step.name)}</span>
				{waiting ? <span className="s-verb">{t.app.waitingIn}</span> : quiet && named !== null ? null : <span className="s-verb">{replaced ? t.qReplaced : quiet ? (step.status === "denied" ? t.denied : verbIn(step, running || step.status === "interrupted" ? t.doing : t.done)) : (t.verb[wordOf(step)] ?? pretty(step.name))}</span>}
				{waiting ? <code className="s-obj">{app?.app || t.app.anApp}</code> : named !== null ? <span className="s-name" title={object}>{named}</span> : chip ? <Chip path={object} /> : object === "" ? null : <code className="s-obj">{object}</code>}
				<Delta d={delta(step)} />
				{opens ? <Chevron /> : null}
				{step.taskId !== null ? <span className="bgtag">{t.moved}</span> : null}
				<span className="s-sp" />
				{/* while its images are open in place, the row does not repeat them */}
				{/* beside an app, an app's row shows what its look saw (the picture card stands aside there) */}
				{images && shown ? null : <Thumbs items={beside && step.output?.look !== undefined ? (step.output.artifacts ?? []).filter((a) => a.kind === "image").slice(-1) : artifactsOf(step)} />}
				{/* a call the model is still writing, or one not yet started, has no time of its own (it read a frozen 0.0s); its place stays, so thumbnails line up */}
				<span className="s-time">{waiting || (step.status === "calling" && step.startedAt === null) || (quiet && ms < 1000 && step.status !== "interrupted") ? null : step.status === "interrupted" ? t.stepInterrupted : `${(ms / 1000).toFixed(1)}s`}</span>
			</div>
			{images && shown ? <InPlace step={step} /> : null}
			{/* a background task: one line, a spinner at its start while it runs (the sliding bar under it is gone) */}
			{step.taskId !== null && task !== undefined ? (
				<div className="s-req">
					{!frozen && task.endedAt === null ? <Busy seed={task.id} size={10} /> : null}
					{titleOf(typeof step.input?.["command"] === "string" ? step.input["command"] : task.command, step.input?.["description"])} · {statusOf(task.label)} · {clock(task.elapsedMs)}
				</div>
			) : null}
			{/* a failed step says what went wrong once, in red: its output (the same message) is not repeated above it */}
			{out && (!quiet || shown) ? (
				<div className="s-out">
					{/* long lines are not wrapped (a diff or a table keeps its columns): the right edge fades where a line goes on */}
					<div className="s-lines" ref={box} data-wide={wide}>
						{lines.map((l, i) => (
							<div key={i} className={l.mark}>
								{rel(l.text) || " "}
							</div>
						))}
					</div>
					{more > 0 ? <div className="more">{fmt(t.more, { n: more })}</div> : null}
				</div>
			) : null}
			{step.status === "failed" && step.error !== null ? <div className="s-err">{rel(quiet && step.error.endsWith(NOTE) ? step.error.slice(0, -NOTE.length) : step.error)}</div> : null}
			{step.status === "denied" ? <div className="s-err">{t.denied_step}</div> : null}
		</div>
	);
}
