/** The terminal's environment (ADR-0068, 3.6): the login shell's own, as the host gets it (shell-env.ts), without Kiso's, Electron's, npm's
 *  and launchd's names, and those a terminal sets itself. Pure: scripts/checks/term-env.mjs. */
export type Env = Readonly<Record<string, string | undefined>>;

const DROP = /^(KISO_|ELECTRON_|npm_|XPC_)|^(__CFBundleIdentifier|TMUX|TMUX_PANE|STY|WINDOW|WINDOWID|TERMCAP|COLUMNS|LINES|_|PWD|OLDPWD|SHLVL)$/i;

export function termEnv(base: Env, folder: string, version: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(base)) if (value !== undefined && !DROP.test(name)) env[name] = value;
	return { ...env, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Kiso", TERM_PROGRAM_VERSION: version, PWD: folder, LANG: env["LANG"] ?? "en_US.UTF-8" };
}
