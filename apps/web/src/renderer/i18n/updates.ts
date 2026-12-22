/** The strings of the releases of kiso web: the chip and its card, the line over the page, the Settings rows. */
export const updates = {
	/** the host was not restarted after an upgrade; the page is the new release already */
	hostBehind: "kiso web was upgraded: restart it to finish",
	/** the host was restarted; the page was open before that */
	pageBehind: "kiso web was upgraded: reload this page to finish",
	/** one release, built again: the host was restarted on a newer build, or the page is newer than the host */
	pageBehindBuild: "kiso web was restarted on a newer build: reload this page to finish",
	hostBehindBuild: "kiso web was rebuilt: restart it to finish",
	versionsApart: "{host} is running, this page is {page}",
	/** in the desktop app, whose own version is another number */
	versionsApartInApp: "agent {host} is running, this page is of agent {page}",
	reloadPage: "Reload",
	updateAvailable: "Update available",
	updateHide: "Hide for this version",
	updateIs: "Kiso {latest} is available (you have {current})",
	updateCopy: "Copy command",
	updateCopied: "Copied",
	updateInstalled: "Update installed",
	updateReady: "Kiso {ready} is installed ({current} is still running)",
	updateRestart: "Restart kiso web to use it",
	updateThen: "then restart kiso web",
	updateWhatsNew: "What's new",
	settingsVersion: "Version",
	settingsAgentVersion: "Agent version",
	agentInApp: "{current}, built into this app",
	updateIsLatest: "{current}, the latest",
	updateOnDisk: "{installed} is installed: restart to use it",
	updateLatest: "{latest} is available",
	updateUnknown: "the latest is not known yet",
	updateCheckNow: "Check now",
	updateChecking: "Checking...",
	settingsUpdates: "Check for updates",
	settingsUpdatesNote: "Asks once a day whether there is a newer version. Nothing about you is sent",
	updateOffByEnv: "Off: KISO_NO_UPDATE_CHECK is set",
} as const;
