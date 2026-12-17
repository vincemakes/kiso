/**
 * Light or dark: the system's, or the choice made in Settings on this device. The choice is a cookie and not page storage because two
 * readers need it before the page is drawn: resources/theme.js, and the desktop app, whose window follows it. It says nothing about anyone.
 */
export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const themeNow = (): Theme => THEMES.find((name) => name === document.documentElement.dataset.theme) ?? "system";

export function chooseTheme(theme: Theme): Theme {
	if (theme === "system") delete document.documentElement.dataset.theme;
	else document.documentElement.dataset.theme = theme;
	document.cookie = `kiso-theme=${theme}; path=/; max-age=34560000; samesite=strict`;
	return theme;
}
