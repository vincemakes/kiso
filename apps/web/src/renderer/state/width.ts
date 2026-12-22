/** The window's widths: under 864 px the Work is the whole window; and the person's own choice for the sidebar in a wide window. */
// under 864 px the Work is the whole window: the sidebar and the overview float over it (one at a time), closed until asked for
export const NARROW = "(max-width: 863px)";
export const isNarrow = (): boolean => matchMedia(NARROW).matches;
// the person's own choice for the sidebar in a wide window, kept across loads (a blocked storage: open, as before)
const SIDE_KEY = "kiso.sidebar";
export const sideSaved = (): boolean => {
	try {
		return localStorage.getItem(SIDE_KEY) !== "0";
	} catch {
		return true;
	}
};
export const sideSave = (on: boolean): void => {
	try {
		localStorage.setItem(SIDE_KEY, on ? "1" : "0");
	} catch {
		// nothing kept: the next load opens it, as before
	}
};
export const onNarrow = (cb: () => void): (() => void) => {
	const m = matchMedia(NARROW);
	m.addEventListener("change", cb);
	return () => m.removeEventListener("change", cb);
};
