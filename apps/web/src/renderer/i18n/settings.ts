/** The Settings page: appearance and notifications. */
export const settings = {
	settingsTheme: "Appearance",
	settingsThemeNote: "For this device. System follows your computer or phone as it changes",
	theme: { system: "System", light: "Light", dark: "Dark" },
	settingsNotify: "Notifications",
	settingsNotifyNote: "While this page is open: when a Work waits for you or finishes and you are looking elsewhere",
	notifyOn: "On",
	notifyTurnOn: "Turn on",
	notifyTurnOff: "Turn off",
	notifyBlocked: "Blocked by the browser: allow notifications for this page in the browser's settings",
	notifyUnsupported: "This browser cannot show notifications",
} as const;
