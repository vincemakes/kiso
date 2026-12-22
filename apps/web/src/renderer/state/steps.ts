import { useSyncExternalStore } from "react";

/** Show each step while Kiso works: off by default, kept on this device as the theme is (a cookie), and in effect at once. */
let on = /(?:^|; )kiso-steps=on(?:;|$)/.test(document.cookie);
const heard = new Set<() => void>();

export function chooseSteps(value: boolean): void {
	on = value;
	document.cookie = `kiso-steps=${value ? "on" : "off"}; path=/; max-age=34560000; samesite=strict`;
	heard.forEach((f) => f());
}

export const useSteps = (): boolean => useSyncExternalStore((f) => (heard.add(f), () => void heard.delete(f)), () => on);
