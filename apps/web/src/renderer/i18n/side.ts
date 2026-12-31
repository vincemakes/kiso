/** The strings of the right side's menu, its Files tab and its Background tasks tab (panels/PlusMenu.tsx, Files.tsx, Tasks.tsx), and its terminals (Term.tsx, and the delete's question). */
export const side = {
	newTab: "Open in a new tab", filter: "Filter files", hideTree: "Hide the files", showTree: "Show the files", pick: "Choose a file to open it here",
	none: "No file by that name.", ignored: "Files git ignores are not searched.", cut: "Only the first {n} files are searched.",
	notListed: "Kiso does not open this folder: it holds what is installed or git's own records.", protectedFile: "Kiso never opens this: it may hold keys or passwords.",
	outside: "Kiso does not open this: it leads outside the folder.", changedIn: "Changed files inside", added: "New", modified: "Changed", deleted: "Deleted",
	running: "Running {n}", finished: "Finished {n}", failed: "Failed", underSecond: "<1 s", stop: "Stop {name}", output: "Output", open: "Show {name}",
	termFailed: "The terminal could not start.", viewer: "{name} opens in its own viewer.", viewerOpen: "Open", deleteTerms: "What runs in its terminals ends with it: {names}.",
};
