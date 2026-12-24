import { Fragment, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ContextParts, EnvReply } from "../../shared/settings.js";
import type { GitReply } from "../../shared/git.js";
import type { TaskRow } from "../../shared/frames.js";
import type { PrRow } from "../../shared/git.js";
import { clock, fmt, t, tokens, windowLabel } from "../i18n/index.js";
import type { State } from "../state/model.js";
import { stepOf, type GitStep } from "../state/panels.js";
import { useOpenTab } from "../panels/context.js";
import { FILES } from "../state/sides.js";
import { artifactIcon, I } from "../stream/Icons.js";
import { nameOf } from "../stream/Artifacts.js";
import { Lines } from "../stream/Step.js";
import { useOpenArtifact } from "../stream/Lightbox.js";
import { outputsOf, railOf, workChangesOf } from "./derive.js";
import { isRunning, taskNameOf } from "../state/taskname.js";
import { isPhone, onPhone } from "../state/phone.js";
import { Environment } from "./Environment.js";
import { CompactAt } from "./CompactAt.js";
import { GitKey } from "./GitDialogs.js";
import { Memory } from "./Memory.js";
import { Tip, type TipData } from "./Tip.js";

const money = (usd: number | null): string => (usd === null ? "—" : `$${usd.toFixed(4)}`);
const pct = (n: number | null): string => (n === null ? "—" : `${Math.round(n)}%`);
const ago = (ms: number): string => (ms < 60_000 ? t.railNow : ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : ms < 86_400_000 ? `${Math.floor(ms / 3_600_000)}h` : `${Math.floor(ms / 86_400_000)}d`);
const SHOWN = 4;
/** the changed files listed at first, and at most after "Show more": a folder with thousands of changes stays light */
const CHANGES_SHOWN = 8;
/** changes this few, with nothing to do about them, are listed outright; more fold under one row (owner 2026-11-27) */
const CHANGES_FEW = 4;
const CHANGES_MAX = 200;
/** the ended background tasks listed at first (finding #15: 69 over five days were 69 rows); the rest are one click away */
const ENDED_SHOWN = 5;

/** A section of the rail: a header that folds it (the name, a count, the chevron after them as in the stream, a figure at the right). */
function Section({ id, name, count, extra, open, onToggle, children }: { readonly id: string; readonly name: string; readonly count?: number; readonly extra?: ReactNode; readonly open: boolean; readonly onToggle: () => void; readonly children: ReactNode }): ReactNode {
	return (
		<section className={`r-sec${open ? "" : " closed"}`} data-section={id}>
			<button className="r-sh" onClick={onToggle} aria-expanded={open} data-act={`fold-${id}`}>
				<b>{name}</b>
				{count !== undefined ? <span className="r-cnt">{count}</span> : null}
				<span className="r-chev">
					<I.chevron />
				</span>
				<span className="grow" />
				{extra}
			</button>
			{open ? <div className="r-bd">{children}</div> : null}
		</section>
	);
}

interface Props {
	readonly state: State;
	readonly env: EnvReply | null;
	/** the Work on the page, and what to do when its Environment changed (read the rows again) */
	readonly session: string;
	/** the folder the Work is in (null: the one in use) */
	readonly where: string | null;
	readonly onEnvChanged: () => void;
	readonly onStopTask: (id: string) => Promise<{ readonly stopped: boolean }>;
	/** the folder's changes from git (null: not read yet); outside git the rail falls back to the Work's own edits from the log */
	readonly git: GitReply | null;
	/** the pull requests this Work opened or was linked to */
	readonly prs: readonly PrRow[];
	/** what the Work's requests always carry, for the Context breakdown (null: not read yet) */
	readonly parts: ContextParts | null;
	readonly onCompactAt: (at: "auto" | "max" | number) => Promise<void>;
	readonly onDialog: (dialog: GitStep) => void;
}

/** Tokens estimated from bytes (about four bytes a token for English and code): the breakdown says it is an estimate. */
const est = (bytes: number): number => Math.round(bytes / 4);
const pctOf = (n: number, of: number | null): string => (of === null || of === 0 ? "" : `${((n / of) * 100).toFixed(1)}%`);

/**
 * The rail: one column of cards, one per subject, glanceable. Where it runs first (the computer, the folder and its parent,
 * the branch), then Context (folded to one row and a bar), the background tasks (only when there are any; named by what they do, running first
 * into one row), the files this Work changed (with the branch when a commit or pull request is offered), and everything it made
 * (opened the one way the stream opens them). It carries no state of the run itself: the stream shows the live
 * step, and the composer stops a run. Every number is read from the stream's state, built from the durable log.
 */
export function Rail({ state, env, session, where, onEnvChanged, onStopTask, git, prs, parts, onCompactAt, onDialog }: Props): ReactNode {
	const rail = railOf(state);
	const phone = useSyncExternalStore(onPhone, isPhone); // on a phone the rail is the sheet of what the run did, with the Workbench's terminal and files
	const openTab = useOpenTab();
	const openArtifact = useOpenArtifact();
	const [hover, setHover] = useState<{ readonly id: string; readonly at: number } | null>(null);
	const [folded, setFolded] = useState<Readonly<Record<string, boolean>>>({ context: true });
	const [allOutputs, setAllOutputs] = useState(false);
	const [allChanges, setAllChanges] = useState(false);
	const [allEnded, setAllEnded] = useState(false);
	const [fileOpen, setFileOpen] = useState(false);
	// another Work starts folded again (a section the person folded stays folded)
	useEffect(() => {
		setAllOutputs(false);
		setAllChanges(false);
		setAllEnded(false);
		setFileOpen(false);
	}, [where, session]);
	const [noStop, setNoStop] = useState<string | null>(null); // a stop the host answered false: why, for a moment
	const toggle = (id: string) => () => setFolded((f) => ({ ...f, [id]: !f[id] }));
	// the card is read from the task on every render, so its clock keeps time with the row
	const tipOf = (x: TaskRow): TipData => ((n) => ({ title: n.name || n.command, meta: isRunning(x) || x.endedAt !== null ? `${n.status} · ${clock(x.elapsedMs)}` : n.status }))(taskNameOf(state, x));
	const over = (id: string) => ({
		onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
			setHover({ id, at: e.currentTarget.getBoundingClientRect().top });
		},
		onMouseLeave: () => setHover(null),
	});
	const u = rail.usage;
	// a profile that states no window is drawn against 200k, the common window (owner 2026-11-02: a number reads better than "?")
	const { tokens: used, window: stated } = state.context;
	const window = stated ?? 200_000;
	const share = used === null ? 0 : Math.min(100, (used / window) * 100);
	const live = state.tasks.filter(isRunning);
	const done = state.tasks.filter((x) => !isRunning(x));
	// running first, newest start first, then the ended, newest end first: output never moves a row
	const ordered = [...live].sort((a, b) => b.startedAt - a.startedAt).concat([...done].sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)));
	const changes = workChangesOf(state, env?.root ?? null);
	const g = git?.repo === true ? git : null;
	const rows = g !== null ? g.files.map((f) => ({ path: f.path, added: f.added ?? 0, removed: f.removed ?? 0, created: f.state === "new", exact: f.added !== null, deleted: f.state === "deleted", dirty: f.dirty })) : changes.map((c) => ({ ...c, deleted: false, dirty: true }));
	// the Context breakdown: the parts every request carries (estimated from bytes), the conversation as the measured rest, the free room
	const fixed = parts === null ? null : [
		{ key: "system", name: t.ctxSystem, tokens: est(parts.system) },
		...(parts.instructions > 0 ? [{ key: "instructions", name: t.ctxInstructions, tokens: est(parts.instructions) }] : []),
		{ key: "tools", name: fmt(t.ctxTools, { n: parts.tools.count }), tokens: est(parts.tools.bytes) },
	];
	// Changes' branch row only when it carries an action (the branch itself is in Environment)
	const step = stepOf(g);
	const action = step === null ? null : <GitKey step={step} className="r-act" onDialog={onDialog} />;
	// the Work's pull requests, plus the folder's branch pull request when the Work did not open it (a link made outside kiso)
	const bp = g?.pr ?? null;
	const prList: readonly PrRow[] = bp === null ? prs : [...prs.map((p) => (p.url === bp.url && p.state === undefined ? { ...p, title: bp.title, state: bp.state as NonNullable<PrRow["state"]>, checks: bp.checks } : p)), ...(prs.some((p) => p.url === bp.url) ? [] : [{ number: bp.number, url: bp.url, repo: "", title: bp.title, state: bp.state as NonNullable<PrRow["state"]>, checks: bp.checks }])];
	// the files fold under one row above the pull requests, PR or not (owner 2026-11-27); with pull requests listed, only the uncommitted
	const fileRows = prList.length > 0 ? rows.filter((r) => r.dirty) : rows;
	const sum = { added: fileRows.reduce((n, c) => n + c.added, 0), removed: fileRows.reduce((n, c) => n + c.removed, 0) };
	const plain = action === null && prList.length === 0 && fileRows.length <= CHANGES_FEW;
	const listed = plain || fileOpen ? fileRows : [];
	const branch = g?.branch ?? env?.branch ?? null;
	const folder = (env?.root ?? "").split("/").pop() || t.railChanges;
	const segments = fixed === null || used === null ? null : [{ key: "conversation", name: t.ctxConversation, tokens: Math.max(0, used - fixed.reduce((n, f) => n + f.tokens, 0)) }, ...fixed];
	const outputs = outputsOf(state);
	const now = Date.now();
	const last = state.turns.at(-1);
	const task = (x: TaskRow): ReactNode => {
		const n = taskNameOf(state, x);
		const on = isRunning(x);
		return (
			<Fragment key={x.id}>
			<div className={`r-row${on ? "" : " dim"}`} data-field="task" data-status={n.status} onClick={() => openTab({ kind: "tasks", task: x.id })} {...over(x.id)}>
				<span className="r-ic"><I.term /></span>
				<span className="r-nm">{n.title}</span>
				<span className="r-mt">{on || x.endedAt !== null ? `${n.status} · ${clock(x.elapsedMs)}` : n.status}</span>
				{on ? <button className="r-stop" aria-label={t.stopTask} title={t.stopTask} data-act="task-stop" onClick={(e) => (e.stopPropagation(), void onStopTask(x.id).then((r) => r.stopped || (setNoStop(x.id), setTimeout(() => setNoStop((c) => (c === x.id ? null : c)), 5_000)), () => undefined))}><i /></button> : null}
			</div>
			{x.waiting === true ? <div className="r-row dim" data-field="task-waiting"><span className="r-ic" /><span className="r-nm wrap">{t.taskWaiting}</span></div> : null}
			{noStop === x.id ? <div className="r-row dim" data-field="stop-note"><span className="r-ic" /><span className="r-nm">{t.stopNone}</span></div> : null}
			</Fragment>
		);
	};
	return (
		<aside className="rail" data-kind="rail">
			<div className="rail-in">
				<div className="rail-h">{t.overview}</div>
				<div className="rail-b">
					{env === null ? null : (
						<Section id="env" name={t.railEnv} open={!folded["env"]} onToggle={toggle("env")}>
							<div className="r-row r-st" data-field="env-where">
								<span className="r-ic">
									<I.computer />
								</span>
								<span className="r-nm">{t.railHere}</span>
							</div>
							<Environment env={env} where={where} session={session} onChanged={onEnvChanged} />
							<Memory key={where} wkey={where} version={`${state.turns.length}/${last?.phase ?? ""}/${last?.items.filter((i) => i.kind === "step" && i.name === "write_file" && i.status === "done").length ?? 0}`} />
						</Section>
					)}
					<section className={`r-sec r-ctx${folded["context"] ? " closed" : ""}`} data-section="context">
						<button className="r-sh" onClick={toggle("context")} aria-expanded={!folded["context"]} data-act="fold-context" data-field="context">
							<b>{t.railContext}</b>
							<span className="r-chev">
								<I.chevron />
							</span>
							<span className="grow" />
							<span className="r-ctxv">
								<b data-field="context-pct">{Math.round(share)}%</b> · {tokens(used ?? 0)} / {windowLabel(window)}
							</span>
						</button>
						<div className="r-meter" aria-hidden="true">
							{segments !== null && window !== null ? segments.map((x) => <b key={x.key} className={`seg-${x.key}`} style={{ width: `${(x.tokens / window) * 100}%` }} />) : <b style={{ width: `${share ?? 0}%` }} />}
						</div>
						{folded["context"] || parts === null ? null : <CompactAt c={parts.compaction} used={used ?? 0} onPick={onCompactAt} />}
						{folded["context"] ? null : (
							<div className="r-kv" data-field="context-detail">
								{segments === null ? null : (
									<div className="r-parts" data-field="context-parts">
										{segments.map((x) => (
											<div key={x.key} className="r-part" data-part={x.key}>
												<i className={`sw seg-${x.key}`} />
												<span title={x.name}>{x.name}</span>
												<b>≈{tokens(x.tokens)}</b>
												<em>{pctOf(x.tokens, window)}</em>
											</div>
										))}
										{window !== null && used !== null ? (
											<div className="r-part" data-part="free">
												<i className="sw seg-free" />
												<span title={t.ctxFree}>{t.ctxFree}</span>
												<b>{tokens(Math.max(0, window - used))}</b>
												<em>{pctOf(Math.max(0, window - used), window)}</em>
											</div>
										) : null}
										<small>{t.ctxEstimate}</small>
									</div>
								)}
								<span>{t.railUsed}</span>
								<b>{used === null ? "—" : used.toLocaleString()}</b>
								<span>{t.railWindow}</span>
								<b>{stated === null ? `${window.toLocaleString()} ${t.railUnstated}` : window.toLocaleString()}</b>
								<span>{t.railFresh}</span>
								<b data-field="usage-fresh">{u?.fresh == null ? "—" : u.fresh.toLocaleString()}</b>
								<span>{t.railOutput}</span>
								<b data-field="usage-output">{u?.output == null ? "—" : u.output.toLocaleString()}</b>
								<span>{t.railCache}</span>
								<b data-field="usage-cache">{pct(u?.cacheRate ?? null)}</b>
								<span>{t.railCost}</span>
								<b data-field="usage-cost">{money(u?.costUsd ?? null)}</b>
								<span>{t.railCalls}</span>
								<b data-field="usage-calls">{String(u?.calls ?? 0)}</b>
							</div>
						)}
					</section>
					{state.tasks.length === 0 ? null : (
						<Section id="tasks" name={t.railTasks} {...(live.length > 0 ? { count: live.length } : {})} open={!folded["tasks"]} onToggle={toggle("tasks")}>
							{(allEnded ? ordered : ordered.slice(0, live.length + ENDED_SHOWN)).map(task)}
							{done.length > ENDED_SHOWN && !allEnded ? (
								<button className="r-row dim" onClick={() => setAllEnded(true)} data-act="more-tasks">
									<span className="r-ic" />
									<span className="r-nm">{fmt(t.railShowMore, { n: done.length - ENDED_SHOWN })}</span>
								</button>
							) : null}
						</Section>
					)}
					{fileRows.length === 0 && action === null && prList.length === 0 ? null : (
						<Section
							id="changes"
							name={t.railChanges}
							count={prList.length === 0 ? fileRows.length : prList.length + (fileRows.length > 0 ? 1 : 0)}
							extra={plain ? <span className="r-mt"><Lines {...sum} /></span> : null}
							open={!folded["changes"]}
							onToggle={toggle("changes")}
						>
							{plain || (fileRows.length === 0 && action === null) ? null : (
								<div className="r-row r-un" data-field="changes-row" title={`${folder}${branch === null ? "" : ` · ${branch}`}\n${fileRows.length === 1 ? t.nFile : fmt(t.nFiles, { n: fileRows.length })}${g?.base != null && g.base !== g.branch ? ` · → ${g.base}${g.ahead > 0 ? ` ↑${g.ahead}` : ""}` : ""}`} onClick={(e) => (e.target as HTMLElement).closest("[data-act]") === null && setFileOpen((o) => !o)}>
									<span className="r-nm">
										{folder}
										{branch === null ? null : <span className="r-sub"> · {branch}</span>}
									</span>
									<span className="r-mt">
										<Lines {...sum} />
									</span>
									{action}
								</div>
							)}
							{prList.map((p) => (
								<a className="r-row r-pr" key={p.url} href={p.url} target="_blank" rel="noreferrer" data-field="pr" data-pr-state={p.state ?? ""} title={`${p.repo === "" ? "" : `${p.repo} `}#${p.number}${p.title ? ` ${p.title}` : ""}`}>
									<span className="r-ic">
										<I.pr />
									</span>
									<span className="r-nm">
										{prs.some((o) => o.repo !== p.repo) ? `${p.repo.split("/").pop()}` : ""}#{p.number}{p.title ? ` ${p.title}` : ""}
									</span>
									{p.additions === undefined ? null : <span className="r-mt"><Lines added={p.additions} removed={p.deletions ?? 0} /></span>}
									{p.checks === undefined ? null : (
										<span className={`r-ci${p.checks.failed > 0 ? " bad" : p.checks.done < p.checks.total ? " run" : ""}`} data-field="pr-checks">
											{p.state === "MERGED" ? t.prMerged : p.state === "CLOSED" ? t.prClosed : p.checks.total === 0 ? "" : `${p.checks.done}/${p.checks.total}`}
										</span>
									)}
								</a>
							))}
							{listed.slice(0, allChanges ? CHANGES_MAX : CHANGES_SHOWN).map((c) => (
								<div className="r-row" key={c.path} data-field="change" title={c.path} onClick={() => openTab({ kind: "changes", scope: "branch", path: c.path })}>
									<span className="r-ic">{artifactIcon("file", c.path)}</span>
									<span className="r-nm">{c.path.split("/").pop()}</span>
									<span className="r-mt">{c.deleted ? t.gitState.deleted : c.created ? t.railNew : c.exact ? <Lines {...c} /> : t.deltaModified}</span>
								</div>
							))}
							{listed.length > CHANGES_SHOWN && !allChanges ? (
								<button className="r-row dim" onClick={() => setAllChanges(true)} data-act="more-changes">
									<span className="r-ic" />
									<span className="r-nm">{fmt(t.railShowMore, { n: fileRows.length - CHANGES_SHOWN })}</span>
								</button>
							) : fileOpen && fileRows.length > CHANGES_MAX && allChanges ? (
								<div className="r-row dim" data-field="changes-unlisted">
									<span className="r-ic" />
									<span className="r-nm">{fmt(t.railUnlisted, { n: fileRows.length - CHANGES_MAX })}</span>
								</div>
							) : null}
						</Section>
					)}
					{outputs.length === 0 ? null : (
						<Section id="outputs" name={t.railOutputs} count={outputs.length} open={!folded["outputs"]} onToggle={toggle("outputs")}>
							{(allOutputs ? outputs : outputs.slice(0, SHOWN)).map((o) => (
								<div className="r-row" key={o.focus} data-field="output" data-artifact={o.focus} title={o.focus.startsWith("log:") ? nameOf(o.focus) : o.focus} onClick={() => openArtifact(o.a)}>
									<span className="r-ic">{artifactIcon(o.a.kind, o.focus)}</span>
									<span className="r-nm">{nameOf(o.focus)}</span>
									<span className="r-mt">{o.at === null ? "" : ago(now - o.at)}</span>
								</div>
							))}
							{outputs.length > SHOWN && !allOutputs ? (
								<button className="r-row dim" onClick={() => setAllOutputs(true)} data-act="more-outputs">
									<span className="r-ic" />
									<span className="r-nm">{fmt(t.railShowMore, { n: outputs.length - SHOWN })}</span>
								</button>
							) : null}
						</Section>
					)}
					{phone ? (
						<section className="r-sec" data-section="bench">
							{([[{ kind: "term" }, t.panelTerm, <I.term />], [FILES, t.panelFiles, <I.folder />]] as const).map(([what, name, icon]) => (
								<button key={what.kind} className="r-row" onClick={() => openTab(what)} data-act={`sheet-${what.kind}`}><span className="r-ic">{icon}</span><span className="r-nm">{name}</span></button>
							))}
						</section>
					) : null}
				</div>
			</div>
			<Tip key={hover?.id} tip={((x) => (x === undefined ? null : tipOf(x)))(state.tasks.find((x) => x.id === hover?.id))} at={hover?.at ?? 0} />
		</aside>
	);
}
