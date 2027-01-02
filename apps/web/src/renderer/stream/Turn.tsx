import { memo, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isPhone } from "../state/phone.js";
import type { TaskRow } from "../../shared/frames.js";
import { ago, fmt, span, t, tokens } from "../i18n/index.js";
import { split, type Ask, type Turn as TurnModel } from "../state/model.js";
import { Answer, CopyButton } from "./Answer.js";
import { MeAttachments } from "./Attachments.js";
import { Approval } from "./Approval.js";
import { ForkContext, OursContext, RunContext, WorkContext } from "./links.js";
import { madeIn, placedIn } from "../rail/derive.js";
import { RootContext } from "./root.js";
import { useNow } from "./useNow.js";
import { Process } from "./Process.js";
import { focusOf, nameOf, Picture, PlacedContext } from "./Artifacts.js";
import { artifactIcon, Check, Copy, Fork, I, Warn } from "./Icons.js";
import { spanOf, type Held } from "../state/wait.js";
import { useOpenArtifact } from "./Lightbox.js";
import { useResized } from "./useResized.js";
import { FailCard } from "./ModelCards.js";

interface Props {
	readonly turn: TurnModel;
	/** changes whenever this turn may have: ended turns pass a constant so they are not redrawn */
	readonly rev: number;
	readonly tasks: readonly TaskRow[];
	/** the run was cut off with the host */
	readonly interrupted: boolean;
	/** null while what is drawn is from before a switch away: the approval cards are shown, and cannot be answered yet */
	readonly onAnswer: ((decisionId: string, allow: boolean, reason?: string) => void) | null;
	/** ADR-0062 § 10b: the last line can be taken back (null: it is running, so the button waits) */
	readonly onRewind?: (() => void) | null;
	/** the run is held because the model sent nothing, again: the person's choice */
	readonly onStall?: (choice: "retry" | "extend" | "switch") => void;
	/** the Work's last run: a refusal on the model's account is a card to act on there, a line on earlier runs */
	readonly last?: boolean;
}

function Footer({ turn }: { readonly turn: TurnModel }): ReactNode {
	const time = turn.startedAt !== null && turn.endedAt !== null ? span(turn.endedAt - turn.startedAt) : "";
	const f = turn.footer;
	if (f === null) return <div className="acts" data-kind="footer">{time}</div>;
	const values = { time, fresh: tokens(f.fresh), output: tokens(f.output), cache: f.cacheRate === null ? "" : Math.round(f.cacheRate) };
	return (
		<div className="acts" data-kind="footer">
			{fmt(f.cacheRate === null ? t.footerNoCache : t.footer, values)}
			{f.tokPerSec != null ? fmt(t.footerRate, { rate: f.tokPerSec }) : null}
		</div>
	);
}

/** Under a reply, on hover: copy, fork from here, and when it finished (the exact time and how long it took in the hover). */
function ReplyActs({ turn, text }: { readonly turn: TurnModel; readonly text: string }): ReactNode {
	const fork = useContext(ForkContext);
	const now = useNow(turn.endedAt !== null, 30_000);
	const endSeq = turn.endSeq;
	return (
		<div className="racts" data-kind="reply-acts">
			{text !== "" ? <CopyButton text={text} /> : null}
			{fork !== null && endSeq !== null ? (
				<button className="ab" title={t.forkHere} aria-label={t.forkHere} data-act="fork" onClick={() => fork(endSeq)}>
					<Fork />
				</button>
			) : null}
			{turn.endedAt !== null ? (
				<span className="ago" data-kind="ago" title={fmt(t.tookAt, { at: new Date(turn.endedAt).toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }), took: turn.startedAt === null ? "?" : span(turn.endedAt - turn.startedAt) })}>
					{ago(turn.endedAt, now)}
				</span>
			) : null}
		</div>
	);
}

/** What the run made, by the Outputs' rule, once each and in the order reached, after its answer, but what its words drew in place; opened the one way. */
function Made({ turn, placed }: { readonly turn: TurnModel; readonly placed: ReturnType<typeof placedIn> }): ReactNode {
	const open = useOpenArtifact();
	const drawn = new Set([...placed.values()].flat().map(focusOf));
	const made = madeIn(turn, useContext(OursContext)).filter((a) => !drawn.has(focusOf(a)));
	if (made.length === 0) return null;
	return (
		<div className="made" data-kind="made">
			{made.map((a) => {
				const focus = focusOf(a);
				const name = nameOf(focus);
				return (
					<button key={focus} className="made-c" data-made={focus} title={focus.startsWith("log:") ? name : focus} onClick={() => open(a)}>
						{artifactIcon(a.kind, focus)}
						<span>{name}</span>
					</button>
				);
			})}
		</div>
	);
}

/** The person's words: past six lines they fold, fading, with "Show more" (and "Show less" once open). */
function MeText({ text }: { readonly text: string }): ReactNode {
	const box = useRef<HTMLDivElement>(null);
	const [long, setLong] = useState(false);
	const [open, setOpen] = useState(false);
	useResized(box, (el) => setLong(el.scrollHeight > el.clientHeight + 1), !open, [text]);
	return (
		<>
			<div ref={box} className={`me${long && !open ? " folded" : ""}${open ? "" : " clamp"}`} data-kind="me">
				{text}
			</div>
			{long ? (
				<button className="me-more" onClick={() => setOpen(!open)} data-act="me-more" aria-expanded={open}>
					{open ? t.showLess : t.showMore}
				</button>
			) : null}
		</>
	);
}

/** How a run ended when it did not finish cleanly and was not stopped: a failed request (a spent key, a refused plan) is said in
 *  words, with what the provider answered, rather than leaving the reply blank. */
function RunEnd({ turn, last }: { readonly turn: TurnModel; readonly last: boolean }): ReactNode {
	const line = turn.outcome === null ? undefined : t.runEnd[turn.outcome];
	if (line === undefined) return null;
	if (last && turn.fail != null) return <FailCard kind={turn.fail} detail={fmt(line, { detail: turn.detail ?? "" })} />;
	return (
		<div className={`run-end${turn.outcome === "error" ? " bad" : ""}`} data-kind="run-end" data-outcome={turn.outcome}>
			{fmt(line, { detail: turn.detail ?? "" })}
		</div>
	);
}

/** The model sent nothing, again, and the run waits: the same request again, the same with 5 minutes for its first word (not after a
 *  request that stayed active for the whole 10: that would be less than it just had), or another model (which stops this run and opens the model menu). Nothing was added to the conversation; Esc stops as always. */
function StallCard({ held, onStall }: { readonly held: Held; readonly onStall: (choice: "retry" | "extend" | "switch") => void }): ReactNode {
	const [sent, setSent] = useState(false);
	const choose = (choice: "retry" | "extend" | "switch"): void => (setSent(true), onStall(choice));
	return (
		<div className="ask stall" data-kind="stall">
			<div className="h">
				<Warn />
				{fmt(held.end === "deadline" ? t.stallDeadline : held.stalls === 1 ? t.stallOnce : t.stallTitle, { span: spanOf(held.boundMs), times: held.stalls === 2 ? t.stallTwice : fmt(t.stallTimes, { n: held.stalls }) })}
			</div>
			<p>{isPhone() ? t.stallBodyTap : t.stallBody}</p>
			<button className="btn pri" disabled={sent} onClick={() => choose("retry")} data-act="stall-retry">{t.stallRetry}</button>
			{held.end === "deadline" ? null : <button className="btn" disabled={sent} onClick={() => choose("extend")} data-act="stall-extend">{t.stallExtend}</button>}
			<button className="btn" disabled={sent} onClick={() => choose("switch")} data-act="stall-switch">{t.stallSwitch}</button>
			<p className="note">{t.stallExtendNote}</p>
		</div>
	);
}

/** One run: the person's line, the process, the approvals still open, the answer, what it made, the live row or the footer. */
export const Turn = memo(function Turn({ turn, tasks, onAnswer, interrupted, onRewind, onStall, last }: Props): ReactNode {
	const { process: items, answer, openAsks } = split(turn);
	const inProcess = items.filter((i) => !(i.kind === "ask" && i.decision === "open"));
	const live = turn.phase === "running" && !interrupted;
	// a run seen running in this view: what it adds fades in; a run read back from the log (opening or switching to a Work) draws at once
	const fresh = useRef(live);
	if (live) fresh.current = true;
	// the footer closes a run once its answer is drawn to the end, not while the steady release is still writing it
	const [drawn, setDrawn] = useState(true);
	const placed = placedIn(turn, useContext(OursContext), useContext(RootContext));
	return (
		<RunContext.Provider value={turn.id}>
			<PlacedContext.Provider value={placed}>
			<div className={fresh.current ? "turn fresh" : "turn"} data-turn={turn.id} data-open={turn.phase === "running" ? "1" : undefined}>
			<MeAttachments pictures={turn.pictures} files={turn.files} />
			<div className="asked">
			{turn.woke !== true && (turn.user !== "" || (turn.pictures.length === 0 && turn.files.length === 0)) ? <MeText text={turn.user} /> : null}
			{turn.user !== "" ? (
				<div className="racts me-acts" data-kind="me-acts">
					<CopyButton text={turn.user} />
					{onRewind === undefined ? null : <button className="ab" disabled={onRewind === null} title={onRewind === null ? (isPhone() ? t.rewindBusyTap : t.rewindBusy) : t.rewind} aria-label={t.rewind} onClick={() => onRewind?.()} data-act="rewind"><I.refresh /></button>}
				</div>
			) : null}
			</div>
			{inProcess.length > 0 || live ? <Process turn={turn} items={inProcess} tasks={tasks} onAnswer={onAnswer} interrupted={interrupted} /> : null}
			{openAsks.map((ask: Ask) => (
				<Approval key={ask.id} ask={ask} items={turn.items} onAnswer={interrupted ? null : onAnswer} />
			))}
			{live && turn.wait?.held != null && onStall !== undefined ? <StallCard key={turn.wait.attempt} held={turn.wait.held} onStall={onStall} /> : null}
			{answer !== null ? <Answer text={answer.text} live={live} onSettled={setDrawn} files={placed.get(answer.id)} /> : null}
			{turn.phase === "ended" && !live && (answer === null || drawn) ? <RunEnd turn={turn} last={last === true} /> : null}
			{turn.phase === "ended" && !live && (answer === null || drawn) ? <Made turn={turn} placed={placed} /> : null}
			{turn.phase === "ended" && !live && (answer === null || drawn) ? <Footer turn={turn} /> : null}
			{turn.phase === "ended" && !live && (answer === null || drawn) ? <ReplyActs turn={turn} text={answer?.text ?? ""} /> : null}
			</div>
			</PlacedContext.Provider>
		</RunContext.Provider>
	);
}, (a, b) => a.turn === b.turn && a.rev === b.rev && a.tasks === b.tasks && a.interrupted === b.interrupted && a.last === b.last);
