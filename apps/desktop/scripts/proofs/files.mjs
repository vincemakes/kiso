// A real file dropped on the app's window goes to the model by its path; the page is given that function and its page tab's door, its frames neither.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, openFile, says, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("files");
const place = scratch("files");
const video = join(place, "holiday film.mov");
writeFileSync(video, Buffer.alloc(6_000_000));
writeFileSync(join(place, "note.txt"), "small\n");
writeFileSync(join(place, ".env"), "TOKEN=made-up-value\n");
const logo = join(place, "logo.png");
writeFileSync(logo, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const work = scratch("files-work");
// a pdf of the folder, which the Files tab draws with the browser's own viewer (finding W3 of 2026-12-28); the web proof pdf-frame has its isolation
const pdf = (words) => {
	const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", `<< /Length ${`BT /F1 24 Tf 40 100 Td (${words}) Tj ET`.length} >>\nstream\nBT /F1 24 Tf 40 100 Td (${words}) Tj ET\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
	let out = "%PDF-1.4\n";
	const at = objects.map((body, i) => ((n) => ((out += `${i + 1} 0 obj\n${body}\nendobj\n`), n))(out.length));
	const xref = out.length;
	return `${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
};
writeFileSync(join(work, "report.pdf"), pdf("Hello from the pdf"));
const app = await start({ home: scratch("files-home"), workspace: work, script: [says("Seen.")] });
check((await app.eval("[typeof window.kisoPathOf, typeof window.kisoBrowser, typeof require, typeof process, typeof window.electron].join()")) === "function,object,undefined,undefined,undefined", "the page is given where a file is and its page tab, and nothing of Electron");
check((await app.eval("window.kisoPathOf(new File(['x'], 'made here.txt'))")) === "", "a file with no place on disk has no path");
const frames = await app.eval(`(async () => { const ask = (f) => new Promise((ok) => { f.onload = () => ok(f); document.body.append(f); }); const own = document.createElement("iframe"); own.src = "/assets/none"; await ask(own); const seen = typeof (own.contentWindow.kisoPathOf ?? own.contentWindow.kisoBrowser); own.remove(); const shut = document.createElement("iframe"); shut.sandbox = "allow-scripts"; shut.srcdoc = "<script>parent.postMessage('frame ' + typeof (window.kisoPathOf ?? window.kisoBrowser), '*')</script>"; const said = new Promise((ok) => addEventListener("message", (e) => String(e.data).startsWith("frame ") && ok(e.data))); document.body.append(shut); const other = await Promise.race([said, new Promise((ok) => setTimeout(() => ok("nothing ran"), 2000))]); shut.remove(); return [seen, other]; })()`);
check(frames[0] === "undefined" && frames[1] !== "frame function" && frames[1] !== "frame object", `a frame that asks for it finds nothing (${frames.join(", ")})`);

const at = await app.eval("(() => { const r = document.querySelector('[data-kind=composer] .box').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
const data = { items: [], files: [video, join(place, "note.txt"), logo, join(place, ".env")], dragOperationsMask: 1 };
for (const type of ["dragEnter", "dragOver", "drop"]) (await app.page.call("Input.dispatchDragEvent", { type, ...at, data }), await sleep(100));
const chips = () => app.eval("[...document.querySelectorAll('[data-attachment]')].map((e) => [e.dataset.attachment, e.textContent, e.title])");
check((await waitUntil(async () => (await chips()).length === 3)) && JSON.stringify(await chips()) === JSON.stringify([["path", "holiday film.mov", video], ["file", "note.txt", "note.txt"], ["image", "", logo]]), `three files dropped on the window: the film by its path, the note as its text, the picture with its file (${JSON.stringify(await chips())})`);
check(((await app.text("[data-kind=attach-note]")) ?? "").startsWith(".env was not added: it is in a place Kiso never reads"), "a small text file of secrets dropped with them is refused");
await app.send("What is this?");
check(await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 20_000), "the line goes");
check((await app.eval("document.querySelector('[data-path]')?.dataset.path")) === video, "and the message has the film's card");
const row = async () => (await app.text(".side .item.on .tt")) ?? "";
check((await waitUntil(async () => (await row()).startsWith("What is this?"), 10_000)) && !(await row()).includes("by path"), `with no title made for it, the sidebar's name for it has no path in it (${await row()})`);
if ((await app.count(".ptabs")) === 0) await app.eval(`document.querySelector("[data-act=workbench]").click()`);
await openFile(app, "report.pdf");
const VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";
const targets = async () => ((await app.page.call("Target.getTargets", {})).result?.targetInfos ?? []).map((t) => t.url);
let seen = [];
check(await waitUntil(async () => (seen = await targets()).some((u) => u.startsWith(VIEWER)), 10_000), `a pdf in the Files tab is drawn by the viewer, not refused (${JSON.stringify(seen.filter((u) => !u.startsWith("devtools")))})`);
check((await app.eval(`document.querySelector('.tabpane:not([style*="none"]) iframe.pageview')?.getAttribute("sandbox") ?? "none"`)) === "none", "its frame has no sandbox attribute; its server's CSP sandbox keeps it apart");
await app.end();
verdict();
