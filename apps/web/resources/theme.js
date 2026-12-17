// The theme chosen on this device (src/renderer/state/theme.ts), set before the first paint so that the page never opens in the wrong one.
// A file of its own, because the page's policy allows no script written into it. No choice: the page follows the system.
(() => {
	const theme = /(?:^|; )kiso-theme=(light|dark)(?:;|$)/.exec(document.cookie)?.[1];
	if (theme === undefined) return;
	document.documentElement.dataset.theme = theme;
	document.querySelector("meta[name=color-scheme]").content = theme;
	document.cookie = `kiso-theme=${theme}; path=/; max-age=34560000; samesite=strict`; // kept for 400 days from the last visit
})();
