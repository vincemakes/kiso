import { useRef, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { fmt, t } from "../i18n/index.js";
import { useKisoPage } from "../state/kisopages.js";
import { handOver, useModelView } from "../state/siteview.js";
import { useAnnotate } from "./Annotate.js";

/** what a page of the model's is as high as, in its own pixels (the desktop app's MODEL_SIZE) */
const HIGH = 800;

/** Whether a key on the veil takes the page: not one that moves the focus or is none, nor Escape, nor a shortcut of the app's. */
export const takes = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">): boolean => !(e.metaKey || e.ctrlKey || e.altKey || /^(Tab|Shift|Control|Alt|Meta|Escape)$/.test(e.key));

/**
 * A page of the model's own, live: the same view the model uses, laid where the hole is (the desktop app's browser/live.ts), whole and
 * at its own ratio. While Kiso has it, a veil of Kiso's own stands over it with a thin edge and the pointer of its last action; a click
 * or a key on the veil takes the page, and is not passed on to it. Moving the pointer, the wheel, another tab and the app's shortcuts
 * take nothing. Under it a bar says who has the page.
 */
export function KisoPage({ tab, onStop }: { readonly tab: string; readonly onStop: () => void }): ReactNode {
	const hole = useRef<HTMLDivElement>(null);
	useModelView(tab, hole);
	const page = useKisoPage(tab);
	const kiso = page === undefined || page.holder === "agent";
	const width = page?.width ?? 1280;
	const at = page?.pointer ?? null;
	const notes = useAnnotate(tab, page?.holder === "human" ? null : t.annotate.using);
	const take = (e: SyntheticEvent): void => (e.preventDefault(), e.stopPropagation(), handOver(tab, false));
	return (
		<div className="browser site kisopage" data-panel-body="kiso" data-holder={page?.holder ?? "agent"}>
			<div className="urlbar">
				<span className="u">
					<i className="dot" />
					<input value={page?.url ?? ""} readOnly aria-label={t.address} data-field="url" />
				</span>
				{notes.button}
			</div>
			<div className="kp-stage">
				<div ref={hole} className="kp-hole" style={{ "--w": width } as React.CSSProperties}>
					{notes.layer}
					{kiso ? (
						<div className="kp-veil" data-overlay="veil" data-veil tabIndex={0} aria-label={t.kiso.using} onPointerDown={take} onKeyDown={(e) => takes(e) && take(e)}>
							{at !== null ? (
								<span className="kp-pointer" style={{ left: `${(at.x / width) * 100}%`, top: `${(at.y / HIGH) * 100}%` }} data-field="pointer">
									<svg viewBox="0 0 16 16" aria-hidden="true">
										<path d="M2 1.5 13.5 7 8 8.4 5.6 14z" />
									</svg>
									<em>{at.name === undefined && at.key === undefined ? t.doing[`browser_${at.act}`] : fmt(t.kiso.at[at.act] ?? "{name}", { name: at.name ?? "", key: at.key ?? "" })}</em>
								</span>
							) : null}
						</div>
					) : null}
				</div>
				<div className="kp-bar" role="status" data-field="holder">
					<i className="dot" />
					{kiso ? (
						<>
							<b>{t.kiso.using}</b>
							<span>{fmt(t.kiso.step, { n: page?.step ?? 0 })}</span>
							<button className="kp-main" onClick={() => handOver(tab, false)} data-act="take-over">
								{t.kiso.take}
							</button>
						</>
					) : (
						<>
							<b>{t.kiso.yours}</b>
							<span>{t.kiso.waiting}</span>
							<button onClick={onStop} data-act="stop-run">
								{t.stop}
							</button>
							<button className="kp-main" disabled={page?.holder === "transferring"} onClick={() => handOver(tab, true)} data-act="give-back">
								{t.kiso.give}
							</button>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
