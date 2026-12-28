// A pdf of the folder in the Files tab is drawn by the browser's own viewer (finding W3 of 2026-12-28): its frame has no sandbox
// attribute, which the viewer refuses, and stays isolated by the preview server's CSP sandbox. A page written as `fake.pdf` is served as a
// pdf (nosniff), so its script never runs, and an html page keeps its frame sandbox. Headless Chrome; the desktop app's files.mjs draws one too.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, launchApp, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("pdf-frame");
const ws = scratch("pdf-ws");
/** a one-page pdf that says `words`, its table of offsets counted */
function pdf(words) {
	const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", `<< /Length ${`BT /F1 24 Tf 40 100 Td (${words}) Tj ET`.length} >>\nstream\nBT /F1 24 Tf 40 100 Td (${words}) Tj ET\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
	let out = "%PDF-1.4\n";
	const at = objects.map((body, i) => ((n) => ((out += `${i + 1} 0 obj\n${body}\nendobj\n`), n))(out.length));
	const xref = out.length;
	return `${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}
writeFileSync(join(ws, "report.pdf"), pdf("Hello from the pdf"));
// a page that calls itself a pdf: were it run, it would say so to kiso's page, with the origin it ran in
const RAN = `<!doctype html><script>parent.postMessage({ ran: self.origin, cookie: (() => { try { return document.cookie; } catch (e) { return e.name; } })() }, "*")</script><p>not a pdf</p>`;
writeFileSync(join(ws, "fake.pdf"), RAN);
writeFileSync(join(ws, "page.html"), RAN);
const app = await launchApp({ data: scratch("pdf-data"), workspace: ws, env: { KISO_WEB_SESSION: "pdf", KISO_WEB_MODE: "full-access" }, fauxScript: [{ events: [{ type: "text_delta", text: "Here." }, { type: "stop", reason: "end_turn" }] }] });
const q = (js) => app.evaluate(js);
await q(`window.__msgs = []; addEventListener("message", (e) => window.__msgs.push(e.data)); true`);
await q(`window.__kiso.send("show the files")`);
await waitUntil(async () => (await app.count("[data-act=workbench]")) === 1, 20_000);
await app.click("[data-act=workbench]");
const FRONT = (sel) => `document.querySelector('.tabpane:not([style*="none"]) ${sel}')`;
async function open(name) {
	await app.click("[data-act=tab-new]");
	await waitUntil(() => q(`document.querySelector("[data-menu=tab-new] [data-open=files]") !== null`));
	await q(`document.querySelector("[data-menu=tab-new] [data-open=files]").click()`);
	await waitUntil(() => q(`${FRONT("[data-field=files-filter]")} !== null`));
	await q(`(() => { const el = ${FRONT("[data-field=files-filter]")}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(name)}); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
	await waitUntil(() => q(`${FRONT(`[data-found="${name}"]`)} !== null`), 10_000);
	await q(`${FRONT(`[data-found="${name}"]`)}.click()`);
	await waitUntil(() => q(`${FRONT("iframe.pageview")}?.dataset.frame?.endsWith(${JSON.stringify(`/${encodeURIComponent(name)}`)}) === true`), 10_000);
	return q(`(() => { const f = ${FRONT("iframe.pageview")}; return { sandbox: f.getAttribute("sandbox"), url: f.dataset.frame }; })()`);
}
/** the frames of other origins, each a target of its own: the pdf's, and the browser's pdf viewer in it once it draws one (refused, there is none) */
const VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";
const frames = async () => (await app.cdp("Target.getTargets", {})).targetInfos.filter((t) => t.type === "iframe").map((t) => t.url);

const shown = await open("report.pdf");
check(shown.sandbox === null, `a pdf's frame has no sandbox attribute (${shown.sandbox})`);
const policy = await fetch(shown.url).then((r) => [r.headers.get("content-type"), r.headers.get("content-security-policy"), r.headers.get("x-content-type-options")]);
check(policy[0] === "application/pdf" && /^sandbox allow-scripts allow-forms;/.test(policy[1] ?? "") && policy[2] === "nosniff", `and its server keeps it in an opaque origin, as a pdf only (${policy.join(" | ")})`);
let seen;
const drawn = await waitUntil(async () => ((seen = await frames()), seen.includes(shown.url) && seen.some((u) => u.startsWith(VIEWER))), 10_000);
check(drawn, `the browser's viewer draws it, where it was refused before (${JSON.stringify(seen)})`);
await sleep(1_500);
await app.shot("pdf-frame");

const fake = await open("fake.pdf");
check(fake.sandbox === null, "a page named .pdf is framed as a pdf");
await sleep(1_500);
check((await q("window.__msgs.filter((m) => m && 'ran' in m).length")) === 0, `and its script never ran, in the page's origin or any (${JSON.stringify(await q("window.__msgs"))})`);
const html = await open("page.html");
check(html.sandbox === "allow-scripts", `an html page keeps its frame sandbox (${html.sandbox})`);
check(await waitUntil(() => q("window.__msgs.some((m) => m && m.ran === 'null')"), 10_000), `and its script runs in an opaque origin only (${JSON.stringify(await q("window.__msgs"))})`);
check((await q(`window.__msgs.filter((m) => m && 'ran' in m).map((m) => m.ran)`)).every((o) => o === "null"), "nothing ran with an origin of its own, nor kiso's");
await app.close();
verdict();
