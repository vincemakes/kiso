// A real file dropped on the app's window goes to the model by its path; the page is given that function and its page tab's door, its frames neither.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, says, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("files");
const place = scratch("files");
const video = join(place, "holiday film.mov");
writeFileSync(video, Buffer.alloc(6_000_000));
writeFileSync(join(place, "note.txt"), "small\n");
writeFileSync(join(place, ".env"), "TOKEN=made-up-value\n");
const logo = join(place, "logo.png");
writeFileSync(logo, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const app = await start({ home: scratch("files-home"), workspace: scratch("files-work"), script: [says("Seen.")] });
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
await app.end();
verdict();
