import { MeAttachments } from "./Attachments.js";
import { Fragment, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { TaskRow } from "../../shared/frames.js";
import { clock, fmt, t, tokens } from "../i18n/index.js";
import { groupDelta, groupLabel, rowsOf, segmentsOf } from "../state/groups.js";
import { folded, type Item, type Step as StepItem, type Turn } from "../state/model.js";
import { Blocks } from "./Answer.js";
import { Approval } from "./Approval.js";
import { Busy } from "./Busy.js";
import { Chevron, I } from "./Icons.js";
import { Delta, doing, Reads, Step } from "./Step.js";
import { useSteps } from "../state/steps.js";
import { signingIn, useKisoPages, useNamed } from "../state/kisopages.js";
import { appNamed, personHas, useApps, useBeside } from "../state/computer.js";
import { useFold } from "./useFold.js";
import { useRelative } from "./root.js";
import { artifactsOf, PinnedContext, PlacedContext, Thumbs } from "./Artifacts.js";
import { RunContext, WorkContext } from "./links.js";
import { PageCard } from "./PageCard.js";
import { AppNotes } from "./AppAsk.js";
import { SessionCard } from "./SessionCard.js";
import { AskCard } from "./AskCard.js";
import { MessagedRow, PeerGroup, PeerRow } from "./PeerRows.js";
import type { Notice } from "../state/notice.js";
import type { Peer } from "../state/peers.js";
import { Thinking } from "./Thinking.js";
import { light } from "./beat.js";
import { useNow } from "./useNow.js";
import { waitLine } from "../state/wait.js";

interface Props {
	/** the run was cut off with the host: nothing is moving, so no spinner */
	readonly interrupted?: boolean;
	readonly turn: Turn;
	/** the items of the process: everything but the answer and the approvals still open */
	readonly items: readonly Item[];
	readonly tasks: readonly TaskRow[];
	readonly onAnswer: ((decisionId: string, allow: boolean, reason?: string) => void) | null;
}

/** What the person chose in a group (folded or not, image rows open, whether by hand, the image opened by itself), kept for this tab: a reload or a switch to another Work and back keeps it. */
interface Kept {
	readonly c?: boolean;
	readonly s: readonly string[];
	readonly h: boolean;
	readonly o: string | null;
}

function recall(key: string): Kept | null {
	try {
		return JSON.parse(sessionStorage.getItem(key) ?? "null") as Kept | null;
	} catch {
		return null;
	}
}

function keep(key: string, kept: Kept): void {
	try {
		sessionStorage.setItem(key, JSON.stringify(kept));
	} catch {
		// no storage: the choices last as long as the page
	}
}

/** How long the live line keeps a step that has ended before it says that the model thinks: a quick one is over before it can be read. */
const READ_MS = 1_200;

/** A runtime notice's line; with a mark, as a row among a group's steps. */
const NoticeLine = ({ notice, mark = false }: { readonly notice: Notice; readonly mark?: boolean }): ReactNode => (
	<div className={`note ${notice.tone}`} data-kind="notice">
		{mark ? <span className="s-ic"><I.clock /></span> : null}
		<span className="what">{notice.name === "" ? notice.text : `${notice.text}:`}</span>
		{notice.name === "" ? null : <span className="name" title={notice.name}>{notice.name}</span>}
		{notice.code === "" ? null : <span className="code">· {notice.code}</span>}
	</div>
);

function Group({ id, items, turn, tasks, onAnswer, interrupted, live }: Omit<Props, "items"> & { readonly id: string; readonly items: readonly Item[]; readonly interrupted: boolean; readonly live: boolean }): ReactNode {
	const store = `kiso-fold:${useContext(WorkContext)}:${useContext(RunContext)}:${id}`;
	const [saved] = useState(() => recall(store));
	// the person's choice (folded or not) wins over the fold at the run's end, both ways; the quiet form (`every` off) folds while live too
	const every = useSteps();
	const [choice, setChoice] = useState<boolean | undefined>(saved?.c);
	// beside an app, the live group stands open, each app's row with its picture: the window is there to watch them (a choice by hand wins)
	const beside = useBeside().on;
	const isFolded = folded(turn, choice, every) && !interrupted && !(beside && live && choice === undefined);
	const [all, setAll] = useState(false);
	const rel = useRelative();
	const body = useRef<HTMLDivElement>(null);
	const fold = useFold(!isFolded, body);
	const wait = turn.wait;
	const now = useNow(live);
	const steps = items.filter((i): i is StepItem => i.kind === "step");
	// image rows opened in place; live, the newest image opens by itself once, if the person follows the bottom and has opened nothing here by hand
	const [shown, setShown] = useState<ReadonlySet<string>>(new Set(saved?.s ?? []));
	const byHand = useRef(saved?.h ?? false);
	const opened = useRef<string | null>(saved?.o ?? null);
	const pinned = useContext(PinnedContext);
	const newest = [...steps].reverse().find((s) => artifactsOf(s).some((a) => a.kind === "image"))?.id;
	// the run, not this group, is what must be live: a picture may arrive after the next narration has begun
	const running = turn.phase === "running" && !interrupted;
	useEffect(() => {
		if (!every || !running || newest === undefined || byHand.current || opened.current === newest || !pinned()) return;
		opened.current = newest;
		setShown((s) => new Set([...s, newest]));
	}, [running, newest, every]);
	useEffect(() => {
		if (choice !== undefined || shown.size > 0) keep(store, { ...(choice !== undefined ? { c: choice } : {}), s: [...shown], h: byHand.current, o: opened.current });
	}, [choice, shown, store]);
	const flip = (id: string): void => setShown((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
	const toggle = (id: string): void => ((byHand.current = true), flip(id));
	// the quiet form's live line: the first step still running (a described command by its description), and how many run with it; after it
	// the last one, until the model thinks, and long enough to be read (owner, 2026-12-23: a moving mark, then what is done now; never "Working")
	const going = steps.filter((s) => s.status === "running" || s.status === "calling" || s.status === "waiting");
	const quiet = live && !every;
	const newestRow = items.at(-1), ran = steps.at(-1);
	const thinks = newestRow?.kind === "thinking" && newestRow.endedAt === null && now - (ran?.endedAt ?? 0) > READ_MS;
	const now1 = quiet ? (going[0] ?? (thinks ? undefined : ran)) : undefined;
	const work = useContext(WorkContext), now1Apps = useApps(work), now1App = appNamed(now1Apps, now1?.name === "computer" ? now1.callId : undefined);
	const now1Page = useNamed(work, now1?.name === "browser" ? now1.callId : undefined);
	const now1Named = (now1App ?? now1Page)?.name;
	const signIn = signingIn(useKisoPages(work)); // its line says so while the person has the page for it
	const step = (item: StepItem): ReactNode => <Step key={item.id} step={item} task={tasks.find((r) => r.id === item.taskId)} frozen={interrupted} shown={shown.has(item.id)} onShow={() => toggle(item.id)} quiet={!every} />;
	const row = (item: Item): ReactNode =>
		item.kind === "thinking" ? <Thinking key={item.id} item={item} open={shown.has(item.id)} onOpen={() => flip(item.id)} /> : item.kind === "step" ? step(item) : item.kind === "ask" ? <Approval key={item.id} ask={item} items={turn.items} onAnswer={interrupted ? null : onAnswer} /> : item.kind === "notice" ? <NoticeLine key={item.id} notice={item} mark /> : null;
	// a long group shows its last 30 rows, the rest behind one button
	const rows = every ? items : rowsOf(items);
	const hidden = all || every ? 0 : Math.max(0, rows.length - 30);
	return (
		<div className={`grp${isFolded ? " folded" : ""}${every ? "" : " quiet"}`} data-kind="group" data-folded={isFolded} {...(choice !== undefined ? { "data-hand": choice ? "closed" : "open" } : {})}>
			<button className="ph" onClick={() => setChoice(!isFolded)} aria-expanded={!isFolded}>
				{/* the one live indicator of a run sits on its last group line: the mark moves beside what is done now; with every step shown, the label shimmers */}
				{quiet ? <span className="s-ic"><Busy seed={turn.id} /></span> : null}
				<span key={live ? "live" : "done"} ref={live && every ? light : null} className={`lab${quiet ? " now" : live ? " shimmer" : ""}`} {...(live ? { "data-kind": "live" } : {})}>
					{quiet ? (signIn ? t.waitingSignIn : now1 === undefined ? t.thinking : `${personHas(now1Apps, now1) ? `${t.app.waitingIn} ${now1App?.app || t.app.anApp}` : doing(now1, rel, now1Named)}${going.length > 1 ? ` ${fmt(t.nRunning, { n: going.length })}` : ""}`) : steps.length === 0 ? t.working : groupLabel(steps, t.did, { more: t.didMore, moreOne: t.didMoreOne, failed: t.didFailed, ended: t.didEnded, endedOne: t.didEndedOne, denied: t.didDenied, interrupted: t.didInterrupted, none: t.didNone }, items.filter((i) => i.kind === "notice"))}
				</span>
				<Delta d={groupDelta(steps)} />
				{quiet ? null : <Chevron />}
				{/* the model has been asked and has said nothing yet: how long (every attempt counted) and how much it was sent, in place of the run's clock */}
				{live && wait != null ? <span className="clk" data-kind="wait">{waitLine(wait, now)}</span> : live ? <span className="clk">{clock(now - (turn.startedAt ?? now))}</span> : null}
				{live && turn.live?.output != null ? <span className="clk">{`${tokens(turn.live.output)} out`}</span> : null}
				{quiet ? <Chevron /> : null}
				{/* a group line sums up a closed group: its newest pictures, but blank ones, show on it only while it is folded */}
				{isFolded ? <Thumbs items={steps.flatMap(artifactsOf)} line /> : null}
			</button>
			{/* a closed group is not in the page at all once it has folded: what was opened in it is kept by the group, which stays */}
			{fold === "gone" ? null : (
				<div ref={body} className={`pw${fold === "shut" ? " shut" : ""}`}>
					<div className="pb">
						<div className="pb-in">
							{hidden > 0 ? (
								<button className="earlier" data-act="earlier" onClick={() => setAll(true)}>
									{fmt(t.earlier, { n: rows.slice(0, hidden).reduce((n, r) => n + (Array.isArray(r) ? r.length : 1), 0) })}
								</button>
							) : null}
							{rows.slice(hidden).map((r) => (Array.isArray(r) ? <Reads key={`reads:${r[0]!.id}`} steps={r} shown={shown.has(`reads:${r[0]!.id}`)} onShow={() => toggle(`reads:${r[0]!.id}`)}>{r.map(step)}</Reads> : row(r)))}
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

/**
 * The process: narration and groups of steps taking turns. With every step shown (Settings), every group is open while the run is
 * live and folds to its own line when the run ends; in the quiet form, the default, a group is its one line from the start, live
 * saying what runs now, and opens by hand to one frame of rows. Either way a choice by hand wins; narration never folds. A group of
 * thinking alone (thinking before narration) has no line of its own, unless it is where the run is now.
 */
export function Process({ turn, items, tasks, onAnswer, interrupted = false }: Props): ReactNode {
	const placed = useContext(PlacedContext);
	const live = turn.phase === "running" && !interrupted;
	const apps = useApps(useContext(WorkContext)), beside = useBeside().on;
	// ADR-0062: a start_session call is drawn as its card or its line, after its group and never folded into it
	const isMessage = (s: (typeof segments)[number] | undefined): boolean => s?.kind === "line" && s.item.kind === "peer" && s.item.event === "message";
	// ADR-0062 § 10c: an ask_user call waiting for its answer is its question card, out of the group, once its questions are in (a
	// streamed call starts before its input: a card mounted then would hold no questions in its state)
	const isStart = (i: Item): boolean => i.kind === "step" && (i.name === "start_session" || i.name === "message" || (i.name === "ask_user" && i.input !== null && !interrupted && i.status !== "done" && i.status !== "failed" && i.status !== "denied" && i.status !== "interrupted"));
	const segments = segmentsOf(items, !useSteps()).map((s) => (s.kind === "group" ? { ...s, items: s.items.filter((i) => !isStart(i)), cards: s.items.filter(isStart) as StepItem[] } : s));
	// while it works, the run's live line is its last group: one that is still empty when the run has nothing in a group yet
	if (live && segments.at(-1)?.kind !== "group") segments.push({ kind: "group", id: "live", items: [], cards: [] });
	const lines = segments.filter((s) => s.kind === "group" && (s.items.some((i) => i.kind !== "thinking") || (live && s === segments.at(-1))));
		return (
		<div className={`proc${live ? "" : " ended"}`} data-kind="process" data-folded={lines.length > 0 && !live && !interrupted}>
			{segments.map((seg, i) => {
				const last = i === segments.length - 1;
				if (seg.kind === "say") return <Blocks key={seg.item.id} className="say" kind="say" text={seg.item.text} live={live && last} files={placed.get(seg.item.id)} />;
				// ADR-0062: messages admitted together (none held, one after another) are one row
				if (seg.kind === "line" && seg.item.kind === "peer") {
					if (seg.item.event !== "message") return <PeerRow key={seg.item.id} peer={seg.item} />;
					if (isMessage(segments[i - 1])) return null; // drawn in the group it starts
					const run: Peer[] = [];
					for (let j = i; isMessage(segments[j]); j++) run.push((segments[j] as { item: Peer }).item);
					return run.length > 1 ? <PeerGroup key={seg.item.id} peers={run} /> : <PeerRow key={seg.item.id} peer={seg.item} />;
				}
				if (seg.kind === "line")
					return seg.item.kind === "steer" ? (
						<Fragment key={seg.item.id}>
							<MeAttachments pictures={seg.item.pictures} files={seg.item.files} />
							{seg.item.text === "" && seg.item.pictures.length + seg.item.files.length > 0 ? null : <div className="steer">{seg.item.text}</div>}
							<div className="read">{t.read}</div>
						</Fragment>
					) : seg.item.kind === "notice" ? (
						<NoticeLine key={seg.item.id} notice={seg.item} />
					) : null;
				const cards = "cards" in seg ? seg.cards.map((c) => (c.name === "message" ? <MessagedRow key={c.id} step={c} /> : c.name === "ask_user" ? <AskCard key={c.id} step={c} /> : <SessionCard key={c.id} step={c} />)) : null;
				if (!lines.includes(seg)) return [...seg.items.map((item) => (item.kind === "thinking" ? <Thinking key={item.id} item={item} /> : null)), cards];
				return (
					<Fragment key={seg.id}>
						<Group id={seg.id} items={seg.items} turn={turn} tasks={tasks} onAnswer={onAnswer} interrupted={interrupted} live={live && last} />
						{/* beside an app, while it works, its rows carry its pictures */}
						{beside && live ? null : <PageCard items={seg.items} all={turn.items} live={live && last} />}
						{apps === undefined ? null : <AppNotes apps={apps} calls={seg.items.flatMap((i) => (i.kind === "step" && i.name === "computer" ? [i.callId] : []))} last={last} />}
						{cards}
					</Fragment>
				);
			})}
		</div>
	);
}
