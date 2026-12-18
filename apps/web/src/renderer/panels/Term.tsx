import { useContext, useEffect, useState, type ReactNode } from "react";
import { isLost, isRunning, taskNameOf } from "../state/taskname.js";
import { RootContext } from "../stream/root.js";
import { clock, fmt, t } from "../i18n/index.js";
import { fetchTaskLog } from "../state/api.js";
import type { State, Step } from "../state/model.js";
import { objectOf } from "../stream/Step.js";
import { I } from "../stream/Icons.js";

interface Props {
	readonly state: State;
	readonly wkey: string | null;
	readonly sessionId: string;
	/** the task or the commands chosen (its tab keeps it); null: not chosen yet */
	readonly chosen: string | null;
	readonly onChoose: (task: string) => void;
}

export const COMMANDS = "commands";

/**
 * Background tasks with their logs, and the latest run's foreground commands with the first lines they printed. A row of its
 * own holds the running tasks, the one in view and Commands; every other task is in one Finished list, each still openable
 * (finding #10).
 */
export function Term({ state, wkey, sessionId, chosen, onChoose }: Props): ReactNode {
	const [log, setLog] = useState<{ readonly lines: readonly string[]; readonly truncated: boolean } | null>(null);
	const [finMenu, setFinMenu] = useState(false);
	const tab = chosen ?? state.tasks.find(isRunning)?.id ?? COMMANDS;
	// what was in view first stays: a task that ends does not move the person elsewhere
	useEffect(() => void (chosen === null && onChoose(tab)), [chosen]);
	const finished = state.tasks.filter((x) => !isRunning(x) && x.id !== tab);
	useEffect(() => {
		document.querySelector(".ttabs .ptab.on")?.scrollIntoView({ inline: "nearest", block: "nearest" });
	}, [tab]);
	// the Finished menu closes on Esc and on a press outside it
	useEffect(() => {
		if (!finMenu) return;
		const key = (e: KeyboardEvent): void => void (e.key === "Escape" && setFinMenu(false));
		const away = (e: MouseEvent): void => void ((!(e.target instanceof Element) || e.target.closest(".pfin") === null) && setFinMenu(false));
		document.addEventListener("keydown", key);
		document.addEventListener("mousedown", away);
		return () => {
			document.removeEventListener("keydown", key);
			document.removeEventListener("mousedown", away);
		};
	}, [finMenu]);
	const task = state.tasks.find((x) => x.id === tab);
	const root = useContext(RootContext);
	const name = task === undefined ? null : taskNameOf(state, task);
	const running = task !== undefined && task.endedAt === null;
	useEffect(() => {
		if (task === undefined) return;
		let alive = true;
		const read = (): void => void fetchTaskLog(wkey, sessionId, task.id).then((l) => alive && setLog(l), () => undefined);
		read();
		const timer = running ? setInterval(read, 1_000) : undefined;
		return () => {
			alive = false;
			if (timer !== undefined) clearInterval(timer);
		};
	}, [task?.id, running, wkey, sessionId]);
	const commands = (state.turns.at(-1)?.items ?? []).filter((i): i is Step => i.kind === "step" && i.name === "shell");
	return (
		<div data-panel-body="term">
			<div className="trow">
				<div className="ttabs" role="tablist">
					{[...state.tasks.filter((x) => isRunning(x) || x.id === tab).map((x) => ({ id: x.id, label: taskNameOf(state, x).title })), { id: COMMANDS, label: t.commandsTab }].map((x) => (
						<button key={x.id} className={`ptab${x.id === tab ? " on" : ""}`} role="tab" aria-selected={x.id === tab} data-task={x.id} title={x.label} onClick={() => onChoose(x.id)}>
							<I.term />
							<span>{x.label}</span>
						</button>
					))}
				</div>
				{finished.length > 0 ? (
					<div className="pfin">
						<button className={`ptab${finMenu ? " on" : ""}`} aria-expanded={finMenu} data-act="finished-tab" onClick={() => setFinMenu((o) => !o)}>
							{fmt(t.finishedTab, { n: finished.length })}
						</button>
						{finMenu ? (
							<div className="pmenu" role="menu" data-kind="finished-list">
								{finished.map((x) => (
									<button key={x.id} role="menuitem" data-finished={x.id} onClick={() => (onChoose(x.id), setFinMenu(false))}>
										<span>{taskNameOf(state, x).title}</span>
										<small>{taskNameOf(state, x).status}</small>
									</button>
								))}
							</div>
						) : null}
					</div>
				) : null}
			</div>
			{task !== undefined && name !== null ? (
				<>
					<div className="tmeta">
						<b>{name.title}</b> · {name.status}{isLost(task) ? "" : ` · ${clock(task.elapsedMs)}`}
					</div>
					<dl className="tdet mono" data-field="task-detail">
						<dt>{t.taskCommand}</dt>
						<dd>{name.command}</dd>
						{(name.folder || root) ? (
							<>
								<dt>{t.taskFolder}</dt>
								<dd>{name.folder || root}</dd>
							</>
						) : null}
						<dt>{t.taskId}</dt>
						<dd>{task.id}</dd>
					</dl>
					<div className="log" data-log="task">
						{log === null || log.lines.length === 0 ? t.noLog : log.lines.join("\n")}
					</div>
					{log?.truncated === true ? <div className="pnote">{t.logCut}</div> : null}
				</>
			) : tab === COMMANDS ? (
				commands.length === 0 ? (
					<div className="empty">{t.noCommands}</div>
				) : (
					commands.map((c) => (
						<div key={c.id} className="cmd" data-command={c.id}>
							<div className="tmeta mono">$ {objectOf(c)}</div>
							<div className="log">{(c.output?.head ?? []).join("\n") || t.noLog}</div>
						</div>
					))
				)
			) : (
				<div className="empty">{t.noTasks}</div>
			)}
		</div>
	);
}
