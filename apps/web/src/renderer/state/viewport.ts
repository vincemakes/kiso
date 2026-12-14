/**
 * A phone's window (styles/phone.css): the part of the page that is in sight, which a browser bar and the keyboard shorten and, on iOS,
 * slide. The stylesheet sizes the window to it, so the header stays at the top and the composer above the keyboard. A finger only: with
 * a mouse nothing is listened to and nothing is set.
 */
const SHEETS = ".cmenu:not(.atp, .cm-sub), .menu, .pmenu, .uppop";

export function fitPhone(): void {
	const seen = window.visualViewport;
	if (seen === null || !matchMedia("(pointer: coarse)").matches) return;
	const { style, classList } = document.documentElement;
	const fit = (): void => {
		if (seen.scale > 1.01) return; // pinched to read something: the window stays as it was
		style.setProperty("--vvh", `${seen.height}px`);
		style.setProperty("--vvt", `${seen.offsetTop}px`);
		// more than a browser bar is gone: the keyboard is up, and covers the home indicator
		classList.toggle("keys", document.documentElement.clientHeight - seen.height > 120);
	};
	seen.addEventListener("resize", fit);
	seen.addEventListener("scroll", fit);
	fit();
	// a menu is a sheet over a veil: a tap on the veil closes it, and presses nothing that lies under it
	let veiled = false;
	addEventListener("pointerdown", (e) => void (veiled = document.querySelector(SHEETS) !== null && (e.target as Element).closest(`${SHEETS}, [aria-expanded=true]`) === null), true);
	addEventListener(
		"click",
		(e) => {
			if (!veiled) return;
			veiled = false;
			e.preventDefault();
			e.stopPropagation();
			document.body.click(); // what closes a menu on a click elsewhere hears this one
		},
		true,
	);
}
