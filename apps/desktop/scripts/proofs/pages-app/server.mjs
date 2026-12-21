// A dev server for the proof, a process of its own: node server.mjs <port>. It says its port on stdout, and at /hits what reached it.
import { createServer } from "node:http";

const hits = [];
const long = Array.from({ length: 20 }, (_, i) => `<section style="height:800px;background:${i % 2 ? "#00f" : "#f00"}"><h2>Screen ${i + 1}</h2></section>`).join("");
const pages = {
	"/": `<title>Home</title><h1>Hello</h1><p>Some <b>text</b>.</p><button disabled>Save</button><input type="password" aria-label="Password" value="hunter2">`,
	"/long": `<title>Long</title><style>body,h2{margin:0}</style>${long}`,
	"/writes": `<title>Writes</title><script>document.cookie = "a=1"; for (let i = 0; i < 3; i++) fetch("/write", { method: "POST", body: "x" });</script><p>writing</p>`,
	"/waits": `<title>Waits</title><h1>Part of it</h1><img src="/never" alt="never">`,
	"/busy": `<title>Busy</title><h1>Busy</h1><script>setTimeout(() => { for (;;); }, 1500)</script>`,
	"/asks": `<title>Asks</title><script>setTimeout(() => { alert("read me"); document.title = String(confirm("sure?")); }, 50)</script><h1>Asked</h1>`,
	"/pops": `<title>Pops</title><h1>Pops</h1><script>window.open("/")</script>`,
	"/reaches": `<title>Reaches</title><h1>Reaches</h1><img src="https://example.com/a.png?token=secret"><script>fetch("http://127.0.0.1:OTHER/data?token=secret").catch(() => 0)</script>`,
	"/moves": `<title>Moves</title><style>body{margin:0;background:#f00;transition:background .2s}body.on{background:#00f}</style><h1 id="n"></h1><script>let frames = 0, ticks = 0, over = ""; const say = () => (n.textContent = "frames " + frames + " ticks " + ticks + over); const step = () => { frames++; say(); requestAnimationFrame(step); }; step(); setInterval(() => ticks++, 20); document.addEventListener("transitionend", () => (over = " turned")); requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add("on")));</script>`,
	"/phone": `<title>Phone</title><meta name="viewport" content="width=device-width"><h1 id="w"></h1><script>const say = () => (w.textContent = "wide " + innerWidth); addEventListener("resize", say); say()</script>`,
};
const server = createServer((req, res) => {
	const path = req.url.split("?")[0];
	if (path === "/hits") return res.end(JSON.stringify(hits));
	if (path === "/end") return res.end("", () => process.exit(0));
	hits.push(`${req.method} ${req.url}`);
	if (path === "/never" || path === "/hang") return;
	if (path === "/down") return res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=x.bin" }).end("x");
	if (path === "/missing") return res.writeHead(404, { "content-type": "text/html" }).end("<title>None</title><h1>Not here</h1>");
	res.writeHead(200, { "content-type": "text/html" }).end((pages[path] ?? pages["/"]).replace("OTHER", process.argv[3] ?? "1"));
});
server.listen(Number(process.argv[2] ?? 0), "127.0.0.1", () => console.log(server.address().port));
