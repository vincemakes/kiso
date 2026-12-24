import { useContext, useEffect, useState, type ReactNode } from "react";
import { clock, fmt, t } from "../i18n/index.js";
import { fetchTaskLog } from "../state/api.js";
import type { TaskRow } from "../../shared/frames.js";
import type { State } from "../state/model.js";
import { isLost, isRunning, taskNameOf } from "../state/taskname.js";
import { Chevron } from "../stream/Icons.js";
import { RootContext } from "../stream/root.js";

interface Props {
	readonly state: State;
	readonly wkey: string | null;
	readonly sessionId: string;
	/** the task asked for (its tab keeps it): opened and in view */
	readonly chosen: string | null;
	readonly onStop: (id: string) => Promise<{ readonly stopped: boolean }>;
}

/** A task's output: the end of its log, read again every second while it runs. */
function Log({ wkey, sessionId, id, running }: { readonly wkey: string | null; readonly sessionId: string; readonly id: string; readonly running: boolean }): ReactNode {
	const [log, setLog] = useState<{ readonly lines: readonly string[]; readonly truncated: boolean } | null>(null);
	useEffect(() => {
		let alive = true;
		const read = (): void => void fetchTaskLog(wkey, sessionId, id).then((l) => alive && setLog(l), () => undefined);
		read();
		const timer = running ? setInterval(read, 1_000) : undefined;
		return () => ((alive = false), timer === undefined ? undefined : clearInterval(timer));
	}, [id, running, wkey, sessionId]);
	return (
		<>
			<div className="log" data-log="task">{log === null || log.lines.length === 0 ? t.noLog : log.lines.join("\n")}</div>
			{log?.truncated === true ? <div className="pnote">{t.logCut}</div> : null}
		</>
	);
}

/**
 * The background tasks: the running ones on top, each with its command, its output open and Stop; then the finished ones, a row each with
 * its time (a failed one in red, with the word; "lost track" keeps its words), which opens to its command, folder, id and output.
 */
export function Tasks({ state, wkey, sessionId, chosen, onStop }: Props): ReactNode {
	const root = useContext(RootContext);
	const running = state.tasks.filter(isRunning);
	const done = state.tasks.filter((x) => !isRunning(x)).reverse();
	// running cards are open unless folded; finished rows are shut unless opened
	const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
	const [finished, setFinished] = useState(true);
	const [noStop, setNoStop] = useState<string | null>(null);
	useEffect(() => {
		if (chosen === null) return;
		const task = state.tasks.find((x) => x.id === chosen);
		setFlipped((all) => new Set([...all].filter((id) => id !== chosen).concat(task !== undefined && !isRunning(task) ? [chosen] : [])));
		if (task !== undefined && !isRunning(task)) setFinished(true);
		requestAnimationFrame(() => document.querySelector(`[data-task-row="${chosen}"]`)?.scrollIntoView({ block: "nearest" }));
	}, [chosen]);
	const flip = (id: string): void => setFlipped((all) => (all.has(id) ? new Set([...all].filter((x) => x !== id)) : new Set([...all, id])));
	const stop = (x: TaskRow): void =>
		void onStop(x.id).then((r) => r.stopped || (setNoStop(x.id), setTimeout(() => setNoStop((c) => (c === x.id ? null : c)), 5_000)), () => undefined);
	if (state.tasks.length === 0) return <div className="empty">{t.noTasks}</div>;
	return (
		<div data-panel-body="tasks">
			{running.length > 0 ? <div className="thead">{fmt(t.side.running, { n: running.length })}</div> : null}
			{running.map((x) => {
				const n = taskNameOf(state, x);
				const open = !flipped.has(x.id);
				return (
					<div key={x.id} className="tcard on" data-task-row={x.id} data-status="running">
						<div className="th">
							<button type="button" className="tt" aria-expanded={open} onClick={() => flip(x.id)} title={n.command}>
								<span className={`cv${open ? " down" : ""}`}><Chevron /></span>
								<i className="dot" />
								<b>{n.title}</b>
							</button>
							<span className="tm">{clock(x.elapsedMs)}</span>
							<button type="button" className="tstop" data-act="task-stop" aria-label={fmt(t.side.stop, { name: n.title })} title={fmt(t.side.stop, { name: n.title })} onClick={() => stop(x)}>
								<i />
							</button>
						</div>
						{noStop === x.id ? <div className="pnote" data-field="stop-note">{t.stopNone}</div> : null}
						{open ? (
							<div className="tbody">
								<div className="tcmd mono">{n.command}</div>
								<Log wkey={wkey} sessionId={sessionId} id={x.id} running />
							</div>
						) : null}
					</div>
				);
			})}
			{done.length > 0 ? (
				<button type="button" className="thead fold" aria-expanded={finished} data-act="finished" onClick={() => setFinished(!finished)}>
					{fmt(t.side.finished, { n: done.length })}
					<span className={`cv${finished ? " down" : ""}`}><Chevron /></span>
				</button>
			) : null}
			{finished
				? done.map((x) => {
						const n = taskNameOf(state, x);
						const open = flipped.has(x.id);
						const failed = n.status.startsWith("failed");
						const took = x.elapsedMs < 1_000 ? t.side.underSecond : clock(x.elapsedMs);
						const when = isLost(x) ? n.status : failed ? `${t.side.failed} · ${took}` : n.status === "finished" ? took : `${n.status} · ${took}`;
						return (
							<div key={x.id} className="tcard" data-task-row={x.id} data-status={n.status}>
								<button type="button" className="th tt" aria-expanded={open} onClick={() => flip(x.id)} title={`${n.title}\n${n.status}`}>
									<span className={`cv${open ? " down" : ""}`}><Chevron /></span>
									<b>{n.title}</b>
									<span className={`tm${failed ? " fail" : ""}`}>{when}</span>
								</button>
								{open ? (
									<div className="tbody">
										<dl className="tdet mono" data-field="task-detail">
											<dt>{t.taskCommand}</dt>
											<dd>{n.command}</dd>
											{n.folder || root ? (
												<>
													<dt>{t.taskFolder}</dt>
													<dd>{n.folder || root}</dd>
												</>
											) : null}
											<dt>{t.taskId}</dt>
											<dd>{x.id}</dd>
										</dl>
										<Log wkey={wkey} sessionId={sessionId} id={x.id} running={false} />
									</div>
								) : null}
							</div>
						);
					})
				: null}
		</div>
	);
}
