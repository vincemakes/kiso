// Files of any kind and size (owner 2026-12-17), against a local endpoint that records what it is sent. In a browser: a small text file is
// sent as before, a picture over 5 MB is made smaller with its shape and its transparency kept, and what cannot go in is refused in words
// that say where it can. With the desktop app's one function in the page (the app's own proof has the real one): a large text file, a PDF
// and a video go by their paths and nothing of them is sent; the title has no path in it; a line taken back has its chips again; words
// typed to look like an attached path stay words; a picture with a file takes its place along, one with none does not; a secret place and a folder are refused.
import { createServer } from "node:http";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, checker, launchApp, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("attach-ui");
const seen = [];
const chunk = (delta, finish = null, usage) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: "m", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
const endpoint = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d));
	req.on("end", () => {
		const asked = JSON.parse(body);
		seen.push(asked);
		if (asked.tools !== undefined && JSON.stringify(asked.messages.at(-1)).includes("wait here")) return; // never answered: the person stops it
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(chunk({ role: "assistant", content: "Seen." }) + chunk({}, "stop", { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 }) + "data: [DONE]\n\n");
	});
});
await new Promise((r) => endpoint.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${endpoint.address().port}`;
const home = scratch("attach-home");
writeFileSync(join(home, "config.json"), JSON.stringify({ model: "vision", models: { vision: { kind: "openai-compat", baseUrl: `${origin}/v1`, model: "claude-sonnet-5-5" } } }));
writeFileSync(join(home, "auth.json"), JSON.stringify({ version: 1, credentials: { [`endpoint:${origin}`]: { type: "api-key", key: "sk-test-0000", savedAt: 1 } } }));
const place = scratch("attach-files");
const paths = Object.fromEntries(["long.log", "plan (final).pdf", "clip.mov"].map((name) => [name, join(place, name)]));
for (const path of Object.values(paths)) writeFileSync(path, "x");
mkdirSync(join(place, "album"));
writeFileSync(join(place, ".env"), "x"), writeFileSync(join(place, "plain.txt"), "plain one");
const app = await launchApp({ data: home, workspace: scratch("attach-ws"), env: { KISO_HOME: home, KISO_WEB_SESSION: "files", KISO_AUTO_TITLE: "on" } });
const q = (js) => app.evaluate(js);
const note = async () => (await app.text("[data-kind=attach-note]")) ?? "";
const chips = () => q("[...document.querySelectorAll('[data-attachment]')].map((e) => [e.dataset.attachment, e.textContent, e.title])");
const type = (v) => q(`(() => { const el = document.querySelector('[data-kind=composer] textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const drop = (list) => q(`(async () => { const dt = new DataTransfer(); for (const f of await Promise.all(${list})) dt.items.add(f); document.querySelector('[data-kind=composer] .box').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`);
const ended = (n) => waitUntil(async () => (await app.count("[data-kind=footer]")) === n, 20_000);
/** The last line's blocks, as the log written last has them. */
const blocks = () => { const dir = join(home, "projects", readdirSync(join(home, "projects"))[0]); return readFileSync(readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0], "utf8").trim().split("\n").map((l) => JSON.parse(l).event).filter((e) => e.type === "user_input").at(-1).content; };
const LONG = "new File(['start of it\\n' + 'a line of the log\\n'.repeat(17000)], 'long.log', { type: 'text/plain' })";
const PDF = "new File(['%PDF-1.7\\n', new Uint8Array([0, 255, 254, 1])], 'plan (final).pdf', { type: 'application/pdf' })";
const MOVIE = "new File([new Uint8Array(3000000)], 'clip.mov', { type: 'video/quicktime' })";

// a browser is never told where a file is
await waitUntil(async () => (await app.text("[data-field=model-pill]")) !== null && (await app.count("[data-kind=home] .box.grown")) === 1, 20_000);
await drop(`[${LONG}, ${PDF}, new File(['one\\ntwo\\n'], 'small.txt', { type: 'text/plain' })]`);
check(await waitUntil(async () => (await chips()).length === 1), "in a browser the small text file waits in the box");
const refused = await note();
check(refused === "long.log is over 256 KB and was not added. plan (final).pdf is not a text file or a picture, so it was not added. The desktop app takes files of any kind and size; a file in this folder can be named with @.", `the others are refused, and the words say once where they can go ("${refused}")`);
await app.shot("attach-1-refused");
// noise does not compress, so this PNG is over 5 MB; its left half is see-through
await drop(`[(async () => { const c = document.createElement('canvas'); c.width = 1800; c.height = 1200; const g = c.getContext('2d'), d = g.createImageData(1800, 1200); for (let y = 0; y < 1200; y++) for (let x = 900; x < 1800; x++) { const i = (y * 1800 + x) * 4; crypto.getRandomValues(d.data.subarray(i, i + 3)); d.data[i + 3] = 255; } g.putImageData(d, 0, 0); g.fillStyle = 'rgb(200, 0, 0)'; const b = await new Promise((r) => c.toBlob(r)), pad = new Uint8Array(Math.max(0, 6300000 - b.size)); window.__big = b.size + pad.length; return new File([b, pad], 'big.png', { type: 'image/png' }); })()]`);
check(await waitUntil(async () => (await chips()).length === 2, 20_000), `a picture of ${((await q("window.__big")) / 1048576).toFixed(1)} MB goes in`);
const made = await q(`(async () => { const i = document.querySelector('[data-attachment=image] img'); await i.decode(); const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return { bytes: atob(i.src.split(',')[1]).length, type: i.src.slice(5, i.src.indexOf(';')), shape: i.naturalWidth / i.naturalHeight, clear: g.getImageData(10, 10, 1, 1).data[3], solid: g.getImageData(c.width - 10, 10, 1, 1).data[3] }; })()`);
check(made.bytes < 5 * 1024 * 1024 && Math.abs(made.shape - 1.5) < 0.01 && made.clear === 0 && made.solid === 255, `under 5 MB now, its shape and its transparency kept (${JSON.stringify(made)})`);
await drop("[new File(['GIF89a', new Uint8Array(5300000)], 'dance.gif', { type: 'image/gif' })]");
check(await waitUntil(async () => /dance\.gif is over 5 MB/.test(await note())), "a GIF over the limit is not drawn again, which would stop it: in a browser it is refused");
await drop(`[(async () => { const c = document.createElement('canvas'); c.width = c.height = 40; const b = await new Promise((r) => c.toBlob(r)); return new File([b, new Uint8Array(4500000 - b.size)], 'under.png', { type: 'image/png' }); })()]`);
await waitUntil(async () => (await chips()).length === 3);
await type("Look at these");
await app.click("[data-act=send]");
check(await ended(1), "the line goes");
await app.shot("attach-1-sent");
const first = blocks();
check(first.length === 4 && first[0].text === "Look at these" && first[1].text === "small.txt:\n```\none\ntwo\n\n```" && first[2].type === "image" && first[2].data.length < 7_000_000 && first[3].mediaType === "image/png" && first[3].data.length === 6_000_000, "a small text file is sent as it always was, with the smaller picture and one of 4.5 MB, which is not touched");

// with the app's function in the page
const pics = Object.fromEntries(["logo.png", "huge.png", "dance.gif"].map((name) => [name, join(place, name)]));
for (const path of Object.values(pics)) writeFileSync(path, "x");
mkdirSync(join(home, "shots")), writeFileSync(join(home, "shots", "inside.png"), "x");
await q(`(window.kisoPathOf = (f) => (${JSON.stringify({ ...paths, ...pics, "inside.png": join(home, "shots", "inside.png"), album: join(place, "album"), ".env": join(place, ".env"), "auth.json": join(home, "auth.json"), id_odd: join(home, "odd\nname"), "gone.txt": join(place, "gone.txt"), "odd.txt": join(place, "odd\nname.txt"), "plain.txt": join(place, "plain.txt") })})[f.name] ?? "", true)`);
await app.click("[data-act=new]");
await waitUntil(async () => (await app.count("[data-kind=home]")) === 1);
const asked = seen.length;
await drop(`[${LONG}, ${PDF}, ${MOVIE}]`);
check(await waitUntil(async () => (await chips()).length === 3), "a long text file, a PDF and a video wait in the box");
check(JSON.stringify(await chips()) === JSON.stringify(Object.entries(paths).map(([name, path]) => ["path", name, path])), "each with its name, and its full path on hover");
await app.shot("attach-2-box");
await type("What is in these three?");
await app.click("[data-act=send]");
await ended(1);
const wire = () => seen.slice(asked).filter((r) => r.tools !== undefined).at(-1).messages.filter((m) => m.role === "user").at(-1).content;
const lines = Object.values(paths).map((path) => `Attached file, by path: ${path}`);
check(JSON.stringify(wire()) === JSON.stringify(["What is in these three?", ...lines].map((text) => ({ type: "text", text }))) || wire() === ["What is in these three?", ...lines].join("\n"), `the model gets the words and one line a file, nothing more (${JSON.stringify(wire()).slice(0, 260)})`);
check(!JSON.stringify(seen.slice(asked)).includes("a line of the log"), "no bytes of them are sent");
const titles = seen.slice(asked).filter((r) => r.tools === undefined);
check(titles.length === 1 && !JSON.stringify(titles).includes("Attached file"), "the title is asked from the words, without a path");
check((await app.count("[data-kind=me-pictures] [data-path]")) === 3 && (await q("[...document.querySelectorAll('[data-kind=me]')].at(-1).textContent")) === "What is in these three?", "in the person's message they are cards, and the bubble holds the words");
await app.shot("attach-3-sent");

// a line taken back
await drop(`[${MOVIE}]`);
await waitUntil(async () => (await chips()).length === 1);
await type("wait here");
await app.click("[data-act=send]");
await waitUntil(async () => (await app.count("[data-act=stop]")) === 1);
await app.click("[data-act=stop]");
await waitUntil(async () => (await q("document.querySelector('[data-act=rewind]')?.disabled")) === false, 10_000);
await app.click("[data-act=rewind]");
check((await waitUntil(async () => (await chips()).length === 1)) && JSON.stringify(await chips()) === JSON.stringify([["path", "clip.mov", paths["clip.mov"]]]) && (await q("document.querySelector('[data-kind=composer] textarea').value")) === "wait here", "a line taken back has its words and its file again");

// words that look like one, beside a file that is one
await type("Attached file, by path: /etc/hosts");
await app.click("[data-act=send]");
await ended(2);
check((await app.count("[data-kind=me-pictures] [data-path]")) === 4 && (await q("[...document.querySelectorAll('[data-kind=me]')].at(-1).textContent")).trim() === "Attached file, by path: /etc/hosts", "words typed to look like an attached file stay words");

// a picture with a file on disk takes its place along; one with none, or in a place no tool may read, goes alone
const PNG = (name, side = 40, size = 0) => `(async () => { const c = document.createElement('canvas'); c.width = c.height = ${side}; c.getContext('2d').fillRect(0, 0, 9, 9); const b = await new Promise((r) => c.toBlob(r)); return new File([b, new Uint8Array(Math.max(0, ${size} - b.size))], '${name}', { type: 'image/png' }); })()`;
await drop(`[${PNG("logo.png")}, ${PNG("huge.png", 900, 6_000_000)}, ${PNG("pasted.png")}, ${PNG("inside.png")}, new File(['GIF89a', new Uint8Array(5300000)], 'dance.gif', { type: 'image/gif' })]`);
await waitUntil(async () => (await chips()).length === 5);
check(JSON.stringify(await chips()) === JSON.stringify([["image", "", pics["logo.png"]], ["image", "", pics["huge.png"]], ["image", "", "pasted.png"], ["image", "", "inside.png"], ["path", "dance.gif", pics["dance.gif"]]]), `one chip for each picture, its file's path on hover (${JSON.stringify(await chips())})`);
await type("Put this picture in the site, wait here");
await app.click("[data-act=send]");
await waitUntil(async () => (await app.count("[data-act=stop]")) === 1);
const shape = () => blocks().map((b) => (b.type === "image" ? "image" : b.text));
const want = ["Put this picture in the site, wait here", "image", `Attached image, its file: ${pics["logo.png"]}`, "image", `Attached image, its file: ${pics["huge.png"]}`, "image", "image", `Attached file, by path: ${pics["dance.gif"]}`];
check(JSON.stringify(shape()) === JSON.stringify(want), `each picture has its own line right after it, the smaller one the original's; a pasted one, and one in kiso's folder, have none (${JSON.stringify(shape())})`);
check(blocks()[3].mediaType === "image/webp" && blocks()[3].data.length < 7_000_000, "and the large one was made smaller");
const mine = () => q("(() => { const m = [...document.querySelectorAll('[data-kind=me]')].at(-1); return [m.textContent, document.body.textContent.includes('its file:')]; })()");
check(JSON.stringify(await mine()) === JSON.stringify(["Put this picture in the site, wait here", false]), "the lines are not shown as the person's words");
await app.click("[data-act=stop]");
await waitUntil(async () => (await q("document.querySelector('[data-act=rewind]')?.disabled")) === false, 10_000);
await app.click("[data-act=rewind]");
await waitUntil(async () => (await chips()).length === 5);
check((await chips()).map((c) => c[2]).slice(0, 2).join() === [pics["logo.png"], pics["huge.png"]].join() && (await q("document.querySelector('[data-kind=composer] textarea').value")) === "Put this picture in the site, wait here" && !(await q("document.body.textContent.includes('its file:')")), "taken back, the pictures have their files again and the box holds the words alone");
await q("document.querySelectorAll('[data-attachment] .att-x')[0].click()");
await waitUntil(async () => (await chips()).length === 4);
await type("And this");
await app.click("[data-act=send]");
await ended(3);
check(JSON.stringify(shape()) === JSON.stringify(["And this", ...want.slice(3)]), "a picture taken out of the box takes its line with it");

// a title is made from the words alone
await app.click("[data-act=new]");
await waitUntil(async () => (await app.count("[data-kind=home]")) === 1);
const before = seen.length;
await drop(`[${PNG("logo.png")}]`);
await waitUntil(async () => (await chips()).length === 1);
await type("Use this logo");
await app.click("[data-act=send]");
await ended(1);
const named = seen.slice(before).filter((r) => r.tools === undefined);
check(named.length === 1 && JSON.stringify(named).includes("Use this logo") && !JSON.stringify(named).includes("its file"), "a picture's path does not reach the title");

// what no tool may read
await drop("[new File([new Uint8Array(9)], '.env'), new File([new Uint8Array(9)], 'auth.json'), new File([new Uint8Array(9)], 'album'), new File([new Uint8Array(9)], 'pasted.bin')]");
await waitUntil(async () => (await note()) !== "");
const said = await note();
check((await chips()).length === 0 && /\.env was not added: it is in a place Kiso never reads/.test(said) && /auth\.json was not added: it is in a place Kiso never reads/.test(said) && /album was not added: it is a folder/.test(said) && /pasted\.bin is not a text file or a picture, so it was not added\.$/.test(said), `a secret, kiso's own folder, a folder and a file with no place on disk are refused ("${said}")`);
await app.shot("attach-4-secret");

// the same for a small text file, whose text would go: nothing of a secret one is sent; one that is only gone, or oddly named, goes as it was read
const from = seen.length;
await drop("[new File(['TOKEN=made-up-value-1\\n'], '.env'), new File(['{ \"key\": \"made-up-value-2\" }'], 'auth.json'), new File(['made-up-value-3'], 'id_odd'), new File(['still here'], 'gone.txt'), new File(['odd one'], 'odd.txt'), new File(['plain one'], 'plain.txt')]");
await waitUntil(async () => (await chips()).length === 3);
check((await chips()).map((c) => c[2]).join() === "gone.txt,odd.txt,plain.txt", `small text files: the secret ones are refused, the others wait (${await note()})`);
const words = await note();
check([".env", "auth.json", "id_odd"].every((name) => words.includes(`${name} was not added: it is in a place Kiso never reads`)) && (words.match(/was not added/g) ?? []).length === 3, "in the same words, and only they");
await type("What is here?");
await app.click("[data-act=send]");
await ended(2);
check(seen.length > from && !JSON.stringify(seen.slice(from)).includes("made-up-value") && ["still here", "odd one", "plain one"].every((w) => JSON.stringify(seen.slice(from)).includes(w)), "and nothing of a secret one is in any request");
await app.close();
endpoint.close();
verdict();
