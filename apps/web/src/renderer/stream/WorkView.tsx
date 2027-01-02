import { MeAttachments } from "./Attachments.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { KeyContext, OursContext, WorkContext } from "./links.js";
import { useHandOver } from "../state/kisopages.js";
import { useAppStop } from "../state/computer.js";
import { Strip } from "./Strip.js";
import { useOpenTab } from "../panels/context.js";
import { oursOf } from "../rail/derive.js";
import { PinnedContext } from "./Artifacts.js";
import { Composer } from "./Composer.js";
import { useLink } from "./LinkLine.js";
import { Turn } from "./Turn.js";
import { elsewhereOf, heldLine, isInterrupted, isLive } from "../state/live.js";
import { READING } from "../state/reading.js";
import { detachableStep } from "../state/model.js";
import type { Session } from "../state/store.js";
import { ElsewhereCard, ResumeCard, VerdictPanel, uncertainOf } from "./Interrupt.js";
import { t, fmt } from "../i18n/index.js";
import { Copy, I } from "./Icons.js";
import { InboxRows } from "./PeerRows.js";
import { askInput, isAsking } from "./AskCard.js";
import { answerStall, rewindLine } from "../state/works.js";

// the input handed to the page at launch is sent once, into the first Work that opens
let autoSent = false;

interface Props {
	readonly session: Session;
	readonly auto: string | null;
	/** what an empty Work shows under its title: the tray under the input box */
	readonly home?: { readonly tray: ReactNode; readonly where: ReactNode; readonly update?: ReactNode; readonly used?: boolean };
	/** an approval a notification pointed at: scrolled to and focused once its card is there */
	readonly focusDecision?: string | null;
	readonly onFocused?: () => void;
	/** a line above the first run (a fork's notice of where it came from) */
	readonly lead?: ReactNode;
}

/** A Work on its way: nothing for the first 300 ms (a quick open never flashes it), then a few grey rows shaped like messages, with a light
 *  shimmer, until the first turn is drawn. */
export const Loading = (): ReactNode => (
	<div className="loading" data-kind="loading" role="status" aria-label={t.loading} aria-busy="true">
		<i className="me-sk" />
		<i />
		<i />
		<i />
	</div>
);

/** One Work: its stream and its input. A Work whose run died offers the resume card. */
/**
 * The line the person may send next after the Work's latest run, when it ended well (plan follow-up, owner 2026-11-03):
 * asked of the host, which asks the Work's own model at most once a run, and only for a run it carried itself (after a
 * restart it has nothing to repeat: none). Coming back to the Work shows the same line again at no cost; the next run
 * clears it.
 */
function useFollowUp(last: Session["state"]["turns"][number] | undefined): string | null {
	const work = useContext(WorkContext);
	const key = useContext(KeyContext);
	const asked = useRef(new Set<string>());
	const [line, setLine] = useState<{ readonly at: string; readonly text: string } | null>(null);
	const at = last === undefined ? "" : `${work}/${last.id}`;
	useEffect(() => {
		if (last === undefined || last.phase !== "ended" || last.outcome !== "completed" || last.endSeq === null || asked.current.has(at)) return;
		asked.current.add(at);
		const q = new URLSearchParams({ session: work, seq: String(last.endSeq), ...(key === null ? {} : { key }) });
		void fetch(`/desk/followup?${q}`)
			.then((r) => (r.ok ? (r.json() as Promise<{ line: string }>) : { line: "" }))
			.then((r) => r.line !== "" && setLine({ at, text: r.line }), () => undefined);
	}, [last, last?.phase, last?.outcome, at, work, key]);
	return line !== null && line.at === at && last?.phase === "ended" ? line.text : null;
}

export function WorkView({ session, auto, home, focusDecision, onFocused, lead }: Props): ReactNode {
	const version = useSyncExternalStore(session.subscribe, session.version);
	const down = useLink(session);
	const { turns, tasks } = session.state;
	// the turns are grown in place (version says when): the same set kept while what it holds is the same, so ended answers stay still
	const ours = useRef<ReadonlySet<string>>(new Set());
	const now = oursOf(turns);
	if (now.size !== ours.current.size || [...now].some((f) => !ours.current.has(f))) ours.current = now;
	const elsewhere = elsewhereOf(session.state); // finding #42: another process holds the Work: watched, nothing answered, stopped or sent here
	const live = isLive(session.state);
	const running = live && elsewhere === null && !session.stale(); // the state kept from before a switch away says nothing yet about a run
	// ADR-0062 S3: with exactly one approval open, a typed line declines it (if it is still open once the line is in) and becomes the next instruction (queued first, so
	// it is admitted once at the boundary after the decline); with several open, none is declined and the line waits as a steer
	const open = isInterrupted(session.state) || elsewhere !== null ? [] : (turns.at(-1)?.items ?? []).filter((i) => i.kind === "ask" && i.decision === "open"); // a run cut off (Resume): its old approval is dead, typing declines nothing
	// ADR-0062 § 10c: a question waiting: the stream ends on "Needs your input", and a typed line is its Other (S2)
	const asking = isAsking(turns) && !isInterrupted(session.state) && elsewhere === null; // a question in a run cut off waits for Resume, not for an answer
	const [workKey, workId] = [useContext(KeyContext), useContext(WorkContext)];
	// a page the model hands to the person (a sign-in) opens in front, on screen only (finding W2: the owner's ruling of 2026-12-28)
	const openTab = useOpenTab();
	useHandOver(workId, (tab) => openTab({ kind: "kiso", tab }));
	useAppStop(workId, useCallback(() => void session.abort(), [session]));
	// ADR-0062 § 10b: the last line, stopped before it did anything, comes back to the box with its attachments
	const rewindOf = (turn: (typeof turns)[number]): { onRewind?: (() => void) | null } =>
		turn.phase === "running" && !turn.items.some((i) => i.kind === "step") ? { onRewind: null } : turn.outcome === "aborted" && !turn.items.some((i) => i.kind === "step" || i.kind === "ask") ? { onRewind: () => void rewindLine(workKey, workId).then((back) => dispatchEvent(new CustomEvent("kiso:restore", { detail: back }))) } : {};
	// the model sent nothing, again: the same request (or with 5 minutes), or stop and pick another model
	const stallOf = (choice: "retry" | "extend" | "switch"): void =>
		void (choice === "switch" ? session.abort().then(() => dispatchEvent(new CustomEvent("kiso:open-menu", { detail: { act: "model", view: "models" } }))) : answerStall(workKey, workId, choice)).catch(() => undefined);
	const steer = (x: Parameters<typeof session.steer>[0]): Promise<void> => asking && typeof x === "string" && askInput.current !== null ? Promise.resolve(askInput.current(x)) : (open.length === 1 && open[0]!.kind === "ask" ? session.steer(x).then(() => ((id) => void ((session.state.turns.at(-1)?.items ?? []).some((i) => i.kind === "ask" && i.decisionId === id && i.decision === "open") && session.approve(id, false)))((open[0] as { decisionId: string }).decisionId)) : session.steer(x));
	// shown again after a switch: until the host has been asked, an approval in it is not offered
	const suggestion = useFollowUp(turns.at(-1));
	const interrupted = isInterrupted(session.state);
	const uncertain = uncertainOf(session.state).length > 0; // never while a run is live (ADR-0038)
	const held = heldLine(session.state, isAsking(turns) || (turns.at(-1)?.items ?? []).some((i) => i.kind === "ask" && i.decision === "open")) ?? (uncertain ? t.verdictFirst : null);
	const message = session.message();
	// Stick to the bottom while the person is there. Once they scroll up, the view is never moved for them: whatever the content does
	// (a step grows, the process folds at the end), the line they were reading stays where it was, and a "Latest" pill offers the way down.
	// (Done here, not by the browser's own scroll anchoring, which one of the two browsers does not have.)
	const scroller = useRef<HTMLDivElement>(null);
	const column = useRef<HTMLDivElement>(null);
	// room kept under the stream while the person reads above: content that shrinks below them (a fold) cannot pull the page up under them
	const spacer = useRef<HTMLDivElement>(null);
	const room = (px: number): void => void (spacer.current !== null && (spacer.current.style.height = `${Math.max(0, px)}px`));
	// how far the view's bottom is above the end of the content: the room is not content, so the person never scrolls into it
	const gap = (el: HTMLElement): number => el.scrollHeight - (spacer.current?.offsetHeight ?? 0) - el.scrollTop - el.clientHeight;
	// and room above, for a fold over them larger than the view can scroll back (the view cannot go above its top)
	const lift = useRef<HTMLDivElement>(null);
	const raise = (px: number): void => void (lift.current !== null && (lift.current.style.height = `${Math.max(0, px)}px`));
	const pinned = useRef(true);
	const anchor = useRef<{ readonly el: Element; readonly top: number } | null>(null);
	// where the view and the content were at the last look: the person's scroll is told from the page's own moves by its direction
	const last = useRef({ top: 0, height: 0, view: 0 });
	const mark = (el: HTMLElement): void => void (last.current = { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight });
	const [behind, setBehind] = useState(false);
	// a fold can leave the view below the content's end (blank under the last line): going back to the end is then a glide, not a
	// jump, and the room goes only once the view is there (removing it first would snap the last line to the bottom)
	const glide = useRef(false);
	const settle = (el: HTMLElement): void => {
		glide.current = false;
		room(0);
		raise(0);
		mark(el);
	};
	const toBottom = (smooth = false): void => {
		endJump();
		pinned.current = true;
		session.view.pos = null;
		setBehind(false);
		room(0);
		raise(0);
		const el = scroller.current;
		if (el === null) return;
		el.scrollTo({ top: el.scrollHeight, ...(smooth ? { behavior: "smooth" } : {}) });
		if (!smooth) mark(el);
	};
	const remember = (): void => {
		const el = scroller.current;
		if (el === null) return;
		// the first block wholly in view that no fold can hide: the person's line, a process header, a block of the answer, a card, a footer
		const top = el.getBoundingClientRect().top;
		let at: Element | undefined;
		for (const turn of Array.from(el.querySelectorAll("[data-turn]"))) if (turn.getBoundingClientRect().bottom > top && (at = Array.from(turn.querySelectorAll(READING)).find((e) => e.getBoundingClientRect().top >= top)) !== undefined) break;
		anchor.current = at === undefined ? null : { el: at, top: at.getBoundingClientRect().top };
		// kept with the Work, so a switch back finds them where they were: the block (its turn and its place among the turn's blocks) and its offset
		const turnEl = at?.closest("[data-turn]");
		session.view.pos = at === undefined || turnEl === null || turnEl === undefined ? null : { turn: turnEl.getAttribute("data-turn")!, n: Array.from(turnEl.querySelectorAll(READING)).indexOf(at), top: at.getBoundingClientRect().top - top };
	};
	// the page's own move to a place (an approval's card, where the person was reading): until it has landed no scroll is read as the
	// person's. It looks once more when the turns it brought into view have their real height; a wheel, a touch, a press or a key ends it
	const jump = useRef<{ frame: number; readonly turn: HTMLElement | null } | null>(null);
	const endJump = (): void => {
		if (jump.current === null) return;
		cancelAnimationFrame(jump.current.frame);
		jump.current.turn?.style.removeProperty("content-visibility");
		jump.current = null;
	};
	const jumpTo = (at: Element, where: number | "center"): void => {
		const el = scroller.current;
		if (el === null) return;
		endJump();
		glide.current = false;
		const mine = (jump.current = { frame: 0, turn: at.closest<HTMLElement>("[data-turn]") });
		mine.turn?.style.setProperty("content-visibility", "visible"); // never drawn, it would stand as a box of the guessed height
		const land = (): void => {
			if (!at.isConnected) return; // answered, or gone, in between
			const box = at.getBoundingClientRect();
			el.scrollTop += box.top - el.getBoundingClientRect().top - (where === "center" ? (el.clientHeight - parseFloat(getComputedStyle(el).scrollPaddingBottom) - box.height) / 2 : where);
			remember();
			pinned.current = gap(el) < 1;
			if (pinned.current) session.view.pos = null;
			anchor.current = { el: at, top: at.getBoundingClientRect().top };
			mark(el);
			setBehind(!pinned.current);
		};
		land();
		mine.frame = requestAnimationFrame(() => (mine.frame = requestAnimationFrame(() => (land(), endJump()))));
	};
	const touched = useRef(-Infinity); // never touched yet: 0 would be the page's own start, a touch in its first second
	const felt = (): void => ((touched.current = performance.now()), endJump());
	useLayoutEffect(() => endJump, []);
	// shown again where the person was reading, not at the end (before the first paint)
	useLayoutEffect(() => {
		const el = scroller.current;
		const saved = session.view.pos;
		const at = saved === null ? undefined : Array.from(column.current?.querySelector(`[data-turn="${CSS.escape(saved.turn)}"]`)?.querySelectorAll(READING) ?? [])[saved.n];
		if (el === null || at === undefined || saved === null) return;
		jumpTo(at, saved.top);
	}, []);
	useEffect(() => {
		const el = scroller.current;
		const col = column.current;
		if (el === null || col === null) return;
		const follow = new ResizeObserver(() => {
			if (pinned.current) return void (glide.current || el.scrollTo({ top: el.scrollHeight }), mark(el));
			const a = anchor.current;
			if (a !== null && a.el.isConnected) {
				let want = el.scrollTop + a.el.getBoundingClientRect().top - a.top;
				if (want < 0) {
					raise((lift.current?.offsetHeight ?? 0) - want);
					want = 0;
				}
				const short = want - (el.scrollHeight - el.clientHeight);
				if (short > 0) room((spacer.current?.offsetHeight ?? 0) + short);
				el.scrollTop = want;
			}
			// the block the person chose stays the anchor through the page's own moves (a fold: re-choosing mid-fold could pick a
			// header whose body then folds under it); another is chosen only when they scroll, or when it is gone
			if (a === null || !a.el.isConnected) remember();
			mark(el);
			if (gap(el) > 40) setBehind(true);
		});
		follow.observe(col);
		// the stream itself gets shorter when the composer grows: at the end it stays at the end; a person reading above keeps their place
		const dock = new ResizeObserver(() => void (pinned.current && !glide.current && (el.scrollTo({ top: el.scrollHeight }), mark(el))));
		dock.observe(el);
		return () => (follow.disconnect(), dock.disconnect());
	}, []);
	// ADR-0067: a notification's Allow is disabled until the host has been read again (a Work shown again from kept state), so the
	// focus waits for it, apart from the jump: the next notification jumps at once, whether or not this one has had its focus
	const endFocus = useRef<() => void>(() => undefined);
	useEffect(() => () => endFocus.current(), []);
	const focusWhenUsable = (decision: string): void => {
		endFocus.current();
		// after a key, a press or a move of the focus, the focus is the person's and is not taken from them
		const was = document.activeElement;
		let typed = false;
		let tries = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const touch = (): void => void (typed = true);
		const signs = ["keydown", "input", "pointerdown"] as const;
		const end = (endFocus.current = (): void => {
			clearTimeout(timer);
			for (const type of signs) removeEventListener(type, touch, true);
		});
		const look = (): void => {
			if (typed || document.activeElement !== was) return end();
			const allow = document.querySelector<HTMLButtonElement>(`[data-decision="${CSS.escape(decision)}"] [data-act=allow]`);
			if (allow !== null && !allow.disabled) return (allow.focus({ preventScroll: true }), end());
			if ((tries += 1) > 40) return end();
			timer = setTimeout(look, 200);
		};
		for (const type of signs) addEventListener(type, touch, true);
		look();
	};
	useEffect(() => {
		if (focusDecision === null || focusDecision === undefined) return;
		let tries = 0;
		const timer = setInterval(() => {
			const card = document.querySelector(`[data-decision="${CSS.escape(focusDecision)}"]`);
			if (card !== null) {
				jumpTo(card, "center");
				focusWhenUsable(focusDecision);
				clearInterval(timer);
				onFocused?.();
			} else if ((tries += 1) > 40) clearInterval(timer);
		}, 200);
		return () => clearInterval(timer);
	}, [focusDecision, onFocused]);
	useEffect(() => {
		if (auto !== null && !autoSent) {
			autoSent = true;
			void session.send(auto);
		}
	}, [session, auto]);
	const isPinned = useCallback(() => pinned.current, []);
	return (
		<PinnedContext.Provider value={isPinned}>
			<div
				className="scroll"
				ref={scroller}
				onWheel={felt}
				onTouchMove={felt}
				onPointerDown={felt}
				onKeyDown={felt}
				onScroll={(e) => {
					// The person moved up (and the content did not shrink, which is the browser pulling the view after a fold): stop following,
					// and, while a run can still fold, keep a screen of room below so a fold under them has somewhere to go. They moved down
					// to the end of the content (not of the room): follow again, and the room goes without moving the view.
					const el = e.currentTarget;
					if (jump.current !== null) return mark(el);
					if (glide.current) return void (gap(el) >= -1 ? settle(el) : mark(el));
					// a taller view (the composer shrank back after a send) makes the browser pull scrollTop in: that is the page, not the person
					// content that shrank and grew back past its height since the last look (Safari sends this scroll before its resize observers) is
					// the page's too: taller content counts as the person's only right after their own touch, wheel, press or key
					const up = el.scrollTop < last.current.top - 1 && el.clientHeight <= last.current.view && (el.scrollHeight === last.current.height || (el.scrollHeight > last.current.height && performance.now() - touched.current < 1000));
					const down = el.scrollTop > last.current.top + 1;
					if (up) {
						if (pinned.current && running) room(el.clientHeight);
						pinned.current = false;
						if (gap(el) > 40) setBehind(true);
					} else if (down && gap(el) < 40) {
						pinned.current = true;
						session.view.pos = null;
						setBehind(false);
						if (gap(el) < -1) {
							// a wheel during the glide cancels it: glide again from wherever it stopped, never drop the room under the view
							const go = (): void => void (glide.current && (gap(el) < -1 ? (el.scrollTo({ top: el.scrollTop + gap(el), behavior: "smooth" }), setTimeout(go, 400)) : settle(el)));
							glide.current = true;
							go();
						} else (room(0), raise(0));
					}
					// a move the page made itself (the anchor kept, above) is no move of the person's: same place as last marked
					if (!pinned.current && (up || down)) remember();
					mark(el);
				}}
			>
				<div ref={lift} aria-hidden="true" />
				<div className="col" ref={column}>
					{!session.loaded() && turns.length === 0 ? <Loading /> : null}
					{turns.length === 0 && home === undefined ? (
						<div className="empty">
							<b>Kiso</b>
						</div>
					) : null}
					{turns.length > 0 ? lead : null}
					<OursContext.Provider value={ours.current}>
					{turns.map((turn, i) => (
						<Turn key={turn.id} turn={turn} rev={i === turns.length - 1 ? version : 0} tasks={tasks} interrupted={interrupted && i === turns.length - 1} onAnswer={session.stale() || elsewhere !== null ? null : (id, allow, reason) => void session.approve(id, allow, reason)} {...(i === turns.length - 1 && turn.user !== "" && elsewhere === null ? rewindOf(turn) : {})} {...(i === turns.length - 1 && elsewhere === null ? { onStall: stallOf } : {})} last={i === turns.length - 1} />
					))}
					</OursContext.Provider>
					{session.pending().map((w) => (
						<div key={w.id} className="pend" data-kind="pending-steer">
							<MeAttachments pictures={w.pictures} files={w.files} />
							{w.text === "" && w.pictures.length + w.files.length > 0 ? null : <div className="steer">{w.text}</div>}
							<div className="pend-acts">
								<button className="ab" title={t.copy} aria-label={t.copy} onClick={() => void navigator.clipboard?.writeText(w.text)} data-act="pending-copy"><Copy /></button>
								{/* taken back, the line returns to the box */}
								<button className="ab" title={t.pendingCancel} aria-label={t.pendingCancel} onClick={() => void session.unsteer(w.id).then((back) => back !== null && dispatchEvent(new CustomEvent("kiso:restore", { detail: back })))} data-act="pending-cancel"><I.close /></button>
								<button className="pend-now" onClick={() => void session.sendNow()} data-act="send-now" title={detachableStep(session.state) ? t.sendNowMoves : t.sendNowStops}>{t.sendNow}</button>
							</div>
							{/* a steer waits for a running command (ADR-0057 Amendment, finding #56); Send now stops the run instead */}
							<div className="pend-note" data-field="pending-note">{detachableStep(session.state) ? t.pendingCommand : t.pendingNote}</div>
						</div>
					))}
					{asking ? <div className="needs" data-kind="needs-input"><span className="dot" />{t.needsInput}</div> : null}
					<InboxRows seen={new Set(turns.flatMap((u) => u.items.flatMap((i) => (i.kind === "peer" ? [i.messageId] : []))))} after={open.length > 0} />
					<div ref={spacer} aria-hidden="true" />
					{elsewhere !== null && live ? <ElsewhereCard pid={elsewhere} /> : uncertain ? <VerdictPanel state={session.state} onVerdict={(id, r) => session.verdict(id, r)} /> : interrupted ? <ResumeCard onResume={() => session.resume()} /> : null}
				</div>
			</div>
			{message !== null ? (
				<div className="toast" data-kind="message">
					{message}
				</div>
			) : null}
			{turns.length === 0 && home !== undefined && home.used !== true && session.loaded() ? (
				<div className="homebox" data-kind="home">
					<h1>{t.homeTitle}</h1>
					{home.update}
					<Composer inline down={down} held={held} view={session.view} running={running} onSend={(x) => session.send(x)} onSteer={(x) => session.steer(x)} onStop={() => void session.abort()}>
						{home.tray}
					</Composer>
				</div>
			) : turns.length === 0 && home !== undefined && home.used !== true && down === null ? null /* maybe home's, once read: a box typed into now would be replaced, the input method's word broken off; one the list says has runs keeps its own */ : (
				<Composer end={behind && turns.length > 0 ? <button className="latest" data-act="latest" onClick={() => toBottom(true)}>{t.latest}</button> : null} down={down} held={held} hint={asking ? t.answerHint : open.length === 1 ? t.declineHint : null} view={session.view} running={running} suggestion={suggestion} onSend={(x) => (toBottom(), session.send(x))} onSteer={steer} onStop={() => void session.abort()}>
					{/* not while it loads: an empty Work becomes home, with its own row, and until then its folder is not known */}
					{session.loaded() ? home?.where : null}
				</Composer>
			)}
			<Strip running={running} asking={asking || open.length > 0} />
		</PinnedContext.Provider>
	);
}
