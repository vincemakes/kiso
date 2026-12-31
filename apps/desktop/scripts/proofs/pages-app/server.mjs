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
	"/logs": `<title>Logs</title><h1>Logs</h1><script>console.log("quiet"); console.error("it broke", { id: 7, token: "tk-in-object" }); console.warn("careful"); fetch("/fails").then(() => fetch("/ok?page=2&token=in-query")); fetch("/again", { method: "POST" }); new WebSocket("ws://" + location.host + "/socket").onerror = () => 0; setTimeout(() => { null.x; }, 20); fetch("http://127.0.0.1:OTHER/data").catch(() => 0);</script>`,
	"/plain": `<title>Plain</title><h1>Plain</h1><p>Your API key: plain-in-text and tokens: 420</p><script>console.warn("session restored, token=plain-in-log"); console.error("token count=12, password:", "plain-in-args"); setTimeout(() => alert("secret = 'plain in a message'"), 20);</script>`,
	"/huge": `<title>Huge</title><h1>Huge</h1><p id="p"></p><script>const huge = "z".repeat(2e6); p.textContent = huge; console.error(huge); fetch("https://example.com/" + "z".repeat(1e6)).catch(() => 0);</script>`,
	"/secrets": `<title>Signed in as horse-battery-9</title><form><input type="password" aria-label="Word" value="horse-battery-9"><input autocomplete="one-time-code" aria-label="Digits" value="4821"><input autocomplete="cc-number" aria-label="Number" value="4111 1111 1111 1111"><input name="api_token" aria-label="Made for you" value="zz-token-value-1"><input aria-label="City" value="Lisbon"><input type="password" value="1"></form><p id="p">One of 1: horse-battery-9 4111111111111111 zz-token-value-1</p><div id="s"></div><script>s.attachShadow({ mode: "open" }).innerHTML = '<input type="password" value="in-the-shadow-1">'; console.error("sent horse-battery-9 and in-the-shadow-1"); fetch("/log?page=2&token=in-query&note=zz-token-value-1"); fetch("/log", { headers: { authorization: "Bearer header-value-1" } }); setTimeout(() => alert("your word is horse-battery-9"), 30);</script>`,
	"/reaches": `<title>Reaches</title><h1>Reaches</h1><img src="https://example.com/a.png?token=secret"><script>fetch("http://127.0.0.1:OTHER/data?token=secret").catch(() => 0)</script>`,
	"/moves": `<title>Moves</title><style>body{margin:0;background:#f00;transition:background .2s}body.on{background:#00f}</style><h1 id="n"></h1><script>let frames = 0, ticks = 0, over = ""; const say = () => (n.textContent = "frames " + frames + " ticks " + ticks + over); const step = () => { frames++; say(); requestAnimationFrame(step); }; step(); setInterval(() => ticks++, 20); document.addEventListener("transitionend", () => (over = " turned")); requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add("on")));</script>`,
	"/rows": `<title>Rows</title><p id="out">none</p>${Array.from({ length: 900 }, (_, i) => `<button onclick="out.textContent = 'Pressed ' + this.textContent">Row ${i}</button>`).join("")}`,
	"/app": `<title>App</title><p id="out">none</p><div id="root">${Array.from({ length: 30 }, (_, i) => `<div class="row" style="cursor:pointer;padding:4px"><span>Order ${1000 + i}</span> <span>shipped</span></div>`).join("")}</div><script>root.addEventListener("click", (e) => { const row = e.target.closest(".row"); if (row) out.textContent = "Opened " + row.firstChild.textContent; });</script>`,
	"/covers": `<title>Covers</title><style>@keyframes slide{from{transform:translateX(0)}to{transform:translateX(300px)}}</style><p id="out">none</p>
<header style="position:fixed;top:0;left:0;right:0;height:200px;background:#ccc;z-index:5">Header</header><div style="height:600px"></div>
<button onclick="out.textContent = 'header'">Under the header</button><div style="height:300px"></div>
<div style="position:relative;display:inline-block"><button onclick="out.textContent = 'boxed'">Behind a box</button><div style="position:absolute;inset:0;background:#fff8"></div></div>
<button onclick="out.textContent = 'faded'">Under a banner</button><button style="animation:slide .4s linear infinite alternate" onclick="out.textContent = 'slid'">Sliding</button>
<button style="width:0;height:0;padding:0;border:0;overflow:hidden" onclick="out.textContent = 'folded'">Folded</button>
<style>.lift:hover, .lifts:hover { transform: translateY(-4px) } .lifts { transition: transform 150ms } .grow:hover { transform: scale(1.15) }</style>
<p><button class="lift" onclick="c('lift')">Lifts</button></p><p><button class="lifts" onclick="c('lifts')">Lifts slowly</button></p><p><button class="grow" onclick="c('grow')">Grows</button></p>
<p><button onmouseenter="this.style.transform = 'translateX(200px)'" onclick="c('jump')">Jumps</button></p>
<div style="width:160px;font:16px/20px monospace">xxxxxxxxxx <a href="#wrapped" onclick="event.preventDefault(); c('wrap')">aaaa bb</a> yyyyyyyyyy</div>
<p><label><input type="checkbox" style="position:absolute;opacity:0;width:0;height:0;margin:0;padding:0;border:0" onchange="c('terms-box')"><a href="#terms" onclick="event.preventDefault(); c('terms')">Terms of the shop</a></label></p>
<label><input type="checkbox" style="position:absolute;opacity:0;width:0;height:0;margin:0;padding:0;border:0" onchange="c('agree')"><span style="display:inline-block;width:16px;height:16px;border:1px solid"></span> I agree</label>
<div role="button" aria-label="Framed" onclick="c('framed')" style="width:300px;height:100px"><iframe srcdoc="<p>card number</p>" style="width:300px;height:100px;border:0"></iframe></div>
<p><span style="position:relative;display:inline-block"><button onmouseenter="this.nextElementSibling.style.display = 'block'" onclick="c('veiled')">Veiled</button><span style="display:none;position:absolute;inset:-4px;background:#fff8"></span></span></p>
<script>window.n = {}; window.c = (k) => { out.textContent = k; n[k] = (n[k] ?? 0) + 1; };</script><div style="height:2000px"></div>
<div id="banner" style="position:fixed;inset:0;background:#f00a;z-index:9;display:none"></div>
<script>window.banner = () => { const b = document.getElementById("banner"); b.style.display = "block"; setTimeout(() => b.remove(), 500); };</script>`,
	"/phone": `<title>Phone</title><meta name="viewport" content="width=device-width"><h1 id="w"></h1><script>const say = () => (w.textContent = "wide " + innerWidth); addEventListener("resize", say); say()</script>`,
};
const server = createServer((req, res) => {
	const path = req.url.split("?")[0];
	if (path === "/hits") return res.end(JSON.stringify(hits));
	if (path === "/end") return res.end("", () => process.exit(0));
	hits.push(`${req.method} ${req.url}`);
	if (path === "/never" || path === "/hang") return;
	if (path === "/down") return res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=x.bin" }).end("x");
	if (path === "/fails") return res.writeHead(500).end("no");
	if (path === "/missing") return res.writeHead(404, { "content-type": "text/html" }).end("<title>None</title><h1>Not here</h1>");
	res.writeHead(200, { "content-type": "text/html" }).end((pages[path] ?? pages["/"]).replace("OTHER", process.argv[3] ?? "1"));
});
server.listen(Number(process.argv[2] ?? 0), "127.0.0.1", () => console.log(server.address().port));
