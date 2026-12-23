/**
 * What moves for as long as a run goes on (the mark, the light over what it does now, the sidebar's dot), on one beat of 30 a second. The cost
 * is in the frames, each one the whole window, so the three share theirs: a change on every screen refresh, or each on its own clock,
 * costs up to twice as much (four times on a 120 Hz screen) and looks no different at these sizes and speeds. Reduced motion: at rest.
 */
const BEAT = 1000 / 30;
const still = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
const drawn = new Set<(now: number) => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let frame = 0;
// read by the proofs: the beats drawn, the time spent drawing them, whether one is pending, and how many things move
const stats = { frames: 0, ms: 0, pending: false, mounted: 0 };
(window as unknown as { __kisoBusy?: typeof stats }).__kisoBusy = stats;
function tick(now: number): void {
	const t0 = performance.now();
	for (const draw of drawn) draw(now);
	stats.frames++;
	stats.ms += performance.now() - t0;
	// the next beat of the page's own clock, which the dots step on too, so they change in one frame (a frame's time may be a little before the beat it shows)
	timer = setTimeout(() => (frame = requestAnimationFrame(tick)), (Math.floor((now + 8) / BEAT) + 1) * BEAT - performance.now());
}

/** Draw on every beat until the answer is called; with motion reduced, once. */
export function onBeat(draw: (now: number) => void): () => void {
	draw(0);
	if (still()) return () => undefined;
	drawn.add(draw);
	if (drawn.size === 1) frame = requestAnimationFrame(tick);
	stats.pending = true;
	stats.mounted = drawn.size;
	return () => {
		drawn.delete(draw);
		stats.mounted = drawn.size;
		if (drawn.size > 0) return;
		clearTimeout(timer);
		cancelAnimationFrame(frame);
		stats.pending = false;
	};
}

/** A live label's light (stream.css, .shimmer), one pass in 1.8 s. As a style animation it makes the page draw at every refresh. */
export const light = (el: HTMLElement | null): (() => void) | undefined => (el === null || still() ? undefined : onBeat((now) => void (el.style.backgroundPosition = `${(-200 * ((now / 1800) % 1)).toFixed(2)}% 0`)));

/** A running row's dot breathes, 2.4 s a breath: the compositor's own animation, no work for the page; all dots together. */
export const breathe = (el: HTMLElement | null): (() => void) | undefined => {
	if (el === null || still()) return undefined;
	const [full, low] = [{ opacity: 1, transform: "none", easing: "ease-in-out" }, { opacity: 0.3, transform: "scale(0.8)", easing: "ease-in-out" }];
	const breath = el.animate([full, low, full], { duration: 2400, iterations: Infinity, easing: `steps(${Math.round(2400 / BEAT)})` });
	breath.startTime = 0;
	return () => breath.cancel();
};
