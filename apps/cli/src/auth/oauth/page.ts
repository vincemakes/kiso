/**
 * Graphite R3c — the page a browser shows when a sign-in comes back to
 * kiso's local callback. It is the one kiso surface outside the terminal,
 * so it looks like kiso.work: the quatrefoil mark and the `kiso` wordmark,
 * the site's warm ground and ink (a dark twin for `prefers-color-scheme:
 * dark`), a small mono status line with its dot, one large headline, one
 * sentence, and the reason in a mono box when there is one. Static — no
 * script, no request, no web font (the system's own faces stand in for
 * the site's) — and every word from outside (the server's
 * `error_description`) is escaped before it reaches the page.
 */

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);

/** The mark of `assets/logo.svg`, in one colour. */
const MARK =
	'<svg class="mark" viewBox="0 0 100 100" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M50 13C57.5 13 65.5 2 79.5 2C90.5 2 98 9.5 98 20.5C98 34.5 87 42.5 87 50C87 57.5 98 65.5 98 79.5C98 90.5 90.5 98 79.5 98C65.5 98 57.5 87 50 87C42.5 87 34.5 98 20.5 98C9.5 98 2 90.5 2 79.5C2 65.5 13 57.5 13 50C13 42.5 2 34.5 2 20.5C2 9.5 9.5 2 20.5 2C34.5 2 42.5 13 50 13ZM50 19C51.2 38.5 61.5 48.8 81 50C61.5 51.2 51.2 61.5 50 81C48.8 61.5 38.5 51.2 19 50C38.5 48.8 48.8 38.5 50 19Z"/></svg>';

const STYLE = [
	":root{--bg:#f7f7f4;--ink:#20211f;--muted:#666761;--line:#d9dad4;--ok:#2f7a3a;--fail:#b3261e;--sans:ui-sans-serif,-apple-system,'Helvetica Neue',Arial,sans-serif;--mono:ui-monospace,'SF Mono',Menlo,monospace;--pad:clamp(20px,5vw,72px)}",
	"@media (prefers-color-scheme:dark){:root{--bg:#151513;--ink:#ecece6;--muted:#9a9b93;--line:#33342f;--ok:#8fd19e;--fail:#f2877a}}",
	"*{box-sizing:border-box}html,body{margin:0;min-height:100%}",
	"body{min-height:100vh;display:flex;flex-direction:column;background:var(--bg);color:var(--ink);font:16px/1.6 var(--sans);-webkit-font-smoothing:antialiased}",
	"header,footer{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:24px var(--pad)}",
	".logo{display:flex;align-items:center;gap:10px;font-size:26px;font-weight:600;letter-spacing:-1.3px}.mark{width:26px;height:26px}",
	".mono{font-family:var(--mono);font-size:11px;letter-spacing:.07em;text-transform:uppercase;color:var(--muted)}",
	"main{flex:1;display:flex;flex-direction:column;justify-content:center;padding:32px var(--pad) 56px;max-width:880px}",
	".state{display:flex;align-items:center;gap:10px}.dot{width:7px;height:7px;border-radius:50%;background:var(--tone)}",
	"h1{margin:22px 0 0;font-size:clamp(40px,7vw,76px);line-height:1.03;font-weight:500;letter-spacing:-.06em}.period{color:var(--muted)}",
	"p.lead{margin:22px 0 0;color:var(--muted);font-size:17px;max-width:34rem}",
	"pre{margin:26px 0 0;padding:14px 16px;border:1px solid var(--line);font:13px/1.55 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere;max-width:40rem}",
	"code{font:14px var(--mono);color:var(--ink)}",
	"footer{border-top:1px solid var(--line)}",
].join("");

export interface CallbackPage {
	/** the dot's colour, and the status line's word */
	readonly kind: "ok" | "fail" | "note";
	/** the headline — its trailing period is drawn muted, like the site's */
	readonly title: string;
	/** one sentence under it */
	readonly body: string;
	/** a reason from outside (the server's), shown verbatim in a mono box */
	readonly detail?: string;
	/** the status line's words (`signed in`, `sign-in failed`) */
	readonly state: string;
}

export function callbackPage(page: CallbackPage): string {
	const tone = page.kind === "ok" ? "var(--ok)" : page.kind === "fail" ? "var(--fail)" : "var(--muted)";
	const title = escapeHtml(page.title.replace(/\.$/, ""));
	return [
		`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`,
		`<title>${escapeHtml(page.title.replace(/\.$/, ""))} · kiso</title><style>${STYLE}</style>`,
		`<header><div class="logo">${MARK}kiso</div><span class="mono">ChatGPT sign-in</span></header>`,
		`<main style="--tone:${tone}"><div class="state mono"><span class="dot"></span>${escapeHtml(page.state)}</div>`,
		`<h1>${title}<span class="period">.</span></h1><p class="lead">${escapeHtml(page.body)}</p>`,
		page.detail === undefined ? "" : `<pre>${escapeHtml(page.detail)}</pre>`,
		`</main><footer><span class="mono">A small core. A long memory.</span><span class="mono">kiso.work</span></footer></html>`,
	].join("");
}
