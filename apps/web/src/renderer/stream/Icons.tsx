import { useId, type ReactNode } from "react";
import type { PrKind } from "../../shared/git.js";

const svg = (children: ReactNode, size = 15): ReactNode => (
	<svg className="ico" viewBox="0 0 24 24" style={{ width: size, height: size }}>
		{children}
	</svg>
);

export const Chevron = (): ReactNode => (
	<svg className="ico chev" viewBox="0 0 24 24" style={{ width: 13, height: 13 }} aria-hidden="true">
		<path d="m9 6 6 6-6 6" />
	</svg>
);
/** The logo (apps/desktop/DESIGN.md, The logo): drawn from scripts/make-icons.mjs, as assets/logo.svg is. */
const MARK = "M50 13C57.5 13 65.5 2 79.5 2C90.5 2 98 9.5 98 20.5C98 34.5 87 42.5 87 50C87 57.5 98 65.5 98 79.5C98 90.5 90.5 98 79.5 98C65.5 98 57.5 87 50 87C42.5 87 34.5 98 20.5 98C9.5 98 2 90.5 2 79.5C2 65.5 13 57.5 13 50C13 42.5 2 34.5 2 20.5C2 9.5 9.5 2 20.5 2C34.5 2 42.5 13 50 13ZM50 19C51.2 38.5 61.5 48.8 81 50C61.5 51.2 51.2 61.5 50 81C48.8 61.5 38.5 51.2 19 50C38.5 48.8 48.8 38.5 50 19Z";
/** In one colour, the text's. */
export const Mark = ({ size = 19 }: { readonly size?: number }): ReactNode => (
	<svg className="mark" viewBox="0 0 100 100" style={{ width: size, height: size }} aria-hidden="true">
		<path fill="currentColor" fillRule="evenodd" d={MARK} />
	</svg>
);
/** The small logo: the mark alone in its colours, no tile (owner, 2026-12-23: a tile at this size is crowded). */
export const Logo = ({ size }: { readonly size: number }): ReactNode => {
	const id = `logo${useId().replace(/\W/g, "")}`; // its own gradient, however many are drawn
	return (
		<svg className="mark" viewBox="0 0 100 100" style={{ width: size, height: size }} aria-hidden="true">
			<linearGradient id={id} gradientUnits="userSpaceOnUse" x1="8" y1="8" x2="92" y2="92">{[1, 2, 3].map((n) => <stop key={n} offset={(n - 1) / 2} style={{ stopColor: `var(--logo-${n})` }} />)}</linearGradient>
			<path fill={`url(#${id})`} fillRule="evenodd" d={MARK} />
		</svg>
	);
};
export const Warn = (): ReactNode => svg(<path d="M12 4 2.5 20h19L12 4ZM12 10v4M12 17.5v.01" />, 16);
export const Plus = (): ReactNode => svg(<path d="M12 5v14M5 12h14" />, 16);
export const Gear = (): ReactNode =>
	svg(
		<>
			<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
			<circle cx="12" cy="12" r="3" />
		</>,
		16,
	);
export const Overview = (): ReactNode => svg(<><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M8 9h8M8 12.5h8M8 16h5" /></>, 17);
export const Sidebar = (): ReactNode => svg(<><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M9.5 4.5v15" /></>, 17);
export const Copy = (): ReactNode => svg(<><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>, 14);
export const Check = (): ReactNode => svg(<path d="m5 12.5 4.5 4.5L19 7.5" />, 14);
/** Fork: Lucide's `split` (ISC), turned a quarter clockwise so the stem comes in from the left and the branches part to the right (owner 2026-11-03). */
export const Fork = (): ReactNode => svg(<g transform="rotate(90 12 12)"><path d="M16 3h5v5" /><path d="M8 3H3v5" /><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3" /><path d="m15 9 6-6" /></g>, 14);
const PR_TIP = { arrow: <path d="M18 15.8V10a3 3 0 0 0-3-3h-4.5M12.5 4.5 10 7l2.5 2.5" />, cross: <path d="M18 15.8v-5M15.8 3.8l4.4 4.4M20.2 3.8l-4.4 4.4" />, dots: <path d="M18 11.4v.01M18 7v.01" strokeWidth="2.4" /> };
/** A pull request by its state: two branches and an arrow; a cross where it cannot go in; dots for a draft; joined once merged. */
export const PrIcon = ({ kind }: { readonly kind: PrKind }): ReactNode => (
	<span className="prk" data-pr-state={kind}>
		{svg(kind === "merged" ? <><circle cx="6" cy="6" r="2.2" /><circle cx="6" cy="18" r="2.2" /><circle cx="18" cy="14" r="2.2" /><path d="M6 8.2v7.6M6.4 8.2A6.5 6.5 0 0 0 12.5 14h3.3" /></> : <><circle cx="6" cy="6" r="2.2" /><circle cx="6" cy="18" r="2.2" /><circle cx="18" cy="18" r="2.2" /><path d="M6 8.2v7.6" />{PR_TIP[kind === "conflict" || kind === "closed" ? "cross" : kind === "draft" ? "dots" : "arrow"]}</>, 14)}
	</span>
);
export const ArrowUp = (): ReactNode => svg(<path d="M12 19V5M6 11l6-6 6 6" />, 16);

/** The rail's and the viewer's set: one 16 px box, one 1.75 stroke (`.i16`), so a branch, a folder and a file read the same size. */
const i16 = (children: ReactNode): (() => ReactNode) => () => (
	<svg className="i16" viewBox="0 0 24 24" aria-hidden="true">
		{children}
	</svg>
);
export const I = {
	down: i16(<path d="M12 5v14m-6-6 6 6 6-6" />),
	search: i16(<><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>),
	eye: i16(<><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></>),
	hand: i16(<path d="M8 12.5V6.2a1.4 1.4 0 0 1 2.8 0V11m0-1V4.6a1.4 1.4 0 0 1 2.8 0V11m0-.5V6a1.4 1.4 0 0 1 2.8 0v5.5m0-2.3a1.4 1.4 0 0 1 2.8 0V15a6 6 0 0 1-6 6h-1.4a6 6 0 0 1-4.6-2.2L4.6 15a1.5 1.5 0 0 1 2.2-2L8 14.2" />),
	note: i16(<path d="M4.5 5h15v10.5H10L5.5 19.5V15.5h-1z" />),
	pen: i16(<path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4z" />),
	shield: i16(<path d="M12 3 5 5.6v5.6c0 4.4 2.9 7.8 7 9.8 4.1-2 7-5.4 7-9.8V5.6zM12 8v4.6M12 15.8v.1" />),
	at: i16(<><circle cx="12" cy="12" r="3.6" /><path d="M15.6 8.4v4.8a2.5 2.5 0 0 0 5 0V12a8.6 8.6 0 1 0-3.4 6.9" /></>),
	grid: i16(<><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>),
	term: i16(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></>),
	branch: i16(<><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="7" r="2" /><path d="M6 7v10M18 9c0 5-6 4-11 8" /></>),
	folder: i16(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />),
	folderOpen: i16(<path d="M3 17V7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1M3 17l2.6-6.2A2 2 0 0 1 7.4 9.6H21l-2.8 7.2a2 2 0 0 1-1.9 1.2H5a2 2 0 0 1-2-1z" />),
	compose: i16(<><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" /><path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z" /></>),
	file: i16(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>),
	laptop: i16(<><rect x="4" y="5" width="16" height="11" rx="2" /><path d="M2.5 19h19" /></>),
	phone: i16(<><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M11 18h2" /></>),
	back: i16(<path d="M19 12H5M11 6l-6 6 6 6" />),
	forward: i16(<path d="M5 12h14M13 6l6 6-6 6" />),
	cube: i16(<path d="M12 3 4 7.5v9L12 21l8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9" />),
	code: i16(<path d="m9 8-4 4 4 4M15 8l4 4-4 4" />),
	globe: i16(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3" /></>),
	image: i16(<><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m21 16-5-5-9 9" /></>),
	md: i16(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 15V9l2.5 3L12 9v6M16 9v6M14 13l2 2 2-2" /></>),
	check: i16(<path d="M5 12.5 10 17l9-10" />),
	computer: i16(<><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>),
	clock: i16(<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>),
	warn: i16(<path d="M12 4 2.5 20h19L12 4ZM12 10v4M12 17.5v.01" />),
	external: i16(<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />),
	clip: i16(<path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8" />),
	close: i16(<path d="M6 6l12 12M18 6 6 18" />),
	download: i16(<path d="M12 4v12M7 11l5 5 5-5M5 20h14" />),
	copy: i16(<><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>),
	chevron: i16(<path d="m6 9 6 6 6-6" />),
	refresh: i16(<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />),
	memory: i16(<path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z" />),
	plus: i16(<path d="M12 5v14M5 12h14" />),
	pr: i16(<><circle cx="6" cy="6" r="2" /><circle cx="6" cy="18" r="2" /><circle cx="18" cy="18" r="2" /><path d="M6 8v8M18 16V9a3 3 0 0 0-3-3h-4M13 4l-2 2 2 2" /></>),
};
/** An artifact's icon by its kind and name: an image, a page, markdown, code or any other file. */
export const artifactIcon = (kind: string, path: string): ReactNode =>
	kind === "image" ? <I.image /> : kind === "page" || /^https?:/.test(path) ? <I.globe /> : /\.(md|markdown)$/i.test(path) ? <I.md /> : /\.(tsx?|jsx?|mjs|css|py|go|rs|json)$/i.test(path) ? <I.code /> : <I.file />;

const ICONS: Readonly<Record<string, ReactNode>> = {
	read_file: svg(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" /><path d="M14 3v5h5" /></>),
	edit_file: svg(<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />),
	shell: svg(<path d="m5 8 5 4-5 4M12 17h7" />),
	search_text: svg(<><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></>),
	list_dir: svg(<path d="M4 6h16M4 12h16M4 18h10" />),
	ask_user: svg(<><circle cx="12" cy="12" r="8" /><path d="M9.5 9.5a2.5 2.5 0 0 1 5 0c0 1.5-2.5 2-2.5 3.5M12 16.5v.01" /></>),
	list_sessions: svg(<path d="M4 7h16M4 12h16M4 17h16M8 4v6M8 14v6" />),
	read_skill: svg(<path d="M5 5a2 2 0 0 1 2-2h12v16H7a2 2 0 0 0-2 2ZM5 19V5M9 7h6" />),
	delegate: svg(<path d="M6 4v8a4 4 0 0 0 4 4h8M18 12l4 4-4 4M6 4 3 7M6 4l3 3" />),
	message: svg(<path d="M4 6h16v10H9l-5 4Z" />),
	start_session: svg(<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2ZM12 9v6M9 12h6" />),
	browser: svg(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3" /></>),
	mcp: svg(<path d="M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0ZM12 18v3" />),
	// an app's window: a frame with its title bar
	computer: svg(<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2ZM4 9h16M7 6.5h.01M9.5 6.5h.01" />),
};
export const toolIcon = (name: string): ReactNode => ICONS[name] ?? (name.startsWith("mcp__") ? ICONS["mcp"] : ICONS["shell"]);
