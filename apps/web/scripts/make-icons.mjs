// Draws the logo's files from one outline (apps/desktop/DESIGN.md, The logo): assets/logo.svg and logo-dark.svg, and in resources/ the tab's
// favicon.svg and favicon-32.png, the app's icon.png and the phones' icon-maskable.png. Chrome renders the PNGs. The desktop app's icon is
// icon.png too. Copies written by hand: MARK in src/renderer/stream/Icons.tsx and in apps/cli/src/auth/oauth/page.ts. Run: node scripts/make-icons.mjs
import { crc32, deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startChrome } from "./proofs/lib.mjs";

const resources = join(dirname(fileURLToPath(import.meta.url)), "../resources");
const assets = join(resources, "../../../assets");

// a quarter of the outline and of the star, turned four times about the centre: the same on all four sides
const turned = ([x, y], k) => (k === 0 ? `${+x.toFixed(2)} ${+y.toFixed(2)}` : turned([100 - y, x], k - 1));
const around = (curves) => [0, 1, 2, 3].map((k) => curves.map((c) => `C${c.map((p) => turned(p, k)).join(" ")}`).join("")).join("");
const MARK = `M50 13${around([[[57.5, 13], [65.5, 2], [79.5, 2]], [[90.5, 2], [98, 9.5], [98, 20.5]], [[98, 34.5], [87, 42.5], [87, 50]]])}ZM50 19${around([[[51.2, 38.5], [61.5, 48.8], [81, 50]]])}Z`;
const TILE = "M29 0H71C84 0 90 1.2 94.4 5.6S100 16 100 29V71C100 84 98.8 90 94.4 94.4S84 100 71 100H29C16 100 10 98.8 5.6 94.4S0 84 0 71V29C0 16 1.2 10 5.6 5.6S16 0 29 0Z";
const scaled = (k) => `translate(${+(50 - 50 * k).toFixed(2)} ${+(50 - 50 * k).toFixed(2)}) scale(${k})`;

const oneColour = (colour, other) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" color="${colour}" role="img" aria-label="kiso">
  <!-- kiso: the mark in one colour, the root "color" attribute; assets/${other} is this file with
       another colour. Drawn by apps/web/scripts/make-icons.mjs. -->
  <path fill="currentColor" fill-rule="evenodd" d="${MARK}"/>
</svg>
`;

const LIGHT = ["#82a8f0", "#c9bdcf", "#f0a17b"], DARK = ["#5478c4", "#6b6472", "#b87350"]; // as --tile-1 to --tile-3 in styles/tokens.css
const stops = (colours) => colours.map((c, i) => `.kiso-tab${i}{stop-color:${c}}`).join("");
const small = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><style>${stops(LIGHT)}@media (prefers-color-scheme:dark){${stops(DARK)}}</style><linearGradient id="kiso-tab" x2="1" y2="1">${[0, 0.5, 1].map((o, i) => `<stop class="kiso-tab${i}" offset="${o}"/>`).join("")}</linearGradient><path fill="url(#kiso-tab)" d="${TILE}"/><path transform="${scaled(0.82)}" fill="#fff" fill-rule="evenodd" d="${MARK}"/></svg>
`;

/** A disc of colour blurred by 15 (a Gaussian), as a gradient: Chrome's own blur leaves streaks at 1024 px. */
const glow = (id, x, y, r, colour, opacity) => {
	const end = r + 45, at = (d) => { let sum = 0; for (let u = -r; u <= r; u++) for (let v = -r; v <= r; v++) if (u * u + v * v <= r * r) sum += Math.exp(-((u - d) ** 2 + v * v) / 450); return sum / (450 * Math.PI); };
	const falls = Array.from({ length: 25 }, (_, i) => `<stop offset="${+(i / 24).toFixed(4)}" stop-color="${colour}" stop-opacity="${(i === 24 ? 0 : at((end * i) / 24) * opacity).toFixed(4)}"/>`).join("");
	return `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${x}" cy="${y}" r="${end}">${falls}</radialGradient>`;
};

/** The large logo: the ground, home's wash made stronger, and the mark in white glass. `view` is the part of the drawing that is seen. */
const large = (ground, view) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}"><defs>
<linearGradient id="t" x2="1" y2="1"><stop stop-color="#dfe8f8"/><stop offset="1" stop-color="#f6e4da"/></linearGradient>
<linearGradient id="f" x1=".35" x2=".65" y2="1"><stop stop-color="#fff" stop-opacity=".92"/><stop offset="1" stop-color="#fff" stop-opacity=".5"/></linearGradient>
<linearGradient id="h" x1=".5" x2=".5" y2="1"><stop stop-color="#fff"/><stop offset=".4" stop-color="#fff" stop-opacity="0"/></linearGradient>
<radialGradient id="l"><stop stop-color="#fff" stop-opacity=".3"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<clipPath id="c"><path d="${MARK}" clip-rule="evenodd"/></clipPath><clipPath id="q"><path d="${ground}"/></clipPath>
<filter id="s" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="1.6" stdDeviation="1.8" flood-color="#161a26" flood-opacity=".22"/></filter>
<filter id="o" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="1.6" stdDeviation="1.6" flood-color="#161a26" flood-opacity=".2"/></filter>
${glow("a", 12, 10, 46, "#7fa6ee", 0.62)}${glow("b", 92, 94, 44, "#efa47f", 0.66)}</defs>
<path d="${ground}" fill="url(#t)" filter="url(#o)"/>
<g clip-path="url(#q)"><path d="${ground}" fill="url(#a)"/><path d="${ground}" fill="url(#b)"/>${ground === TILE ? `<path d="${TILE}" fill="none" stroke="url(#h)" stroke-width="1.1"/>` : ""}</g>
<g transform="${scaled(0.69)}"><path d="${MARK}" fill-rule="evenodd" fill="url(#f)" filter="url(#s)"/><g clip-path="url(#c)"><circle cx="34" cy="6" r="66" fill="url(#l)"/><path d="${MARK}" fill="none" stroke="url(#h)" stroke-width="1.7"/></g></g></svg>`;

const chrome = await startChrome();
const tab = await chrome.open(`data:text/html,${encodeURIComponent("<!doctype html><script>window.__kiso=1</script>")}`);
/** A PNG, each row with the filter that leaves the smallest numbers: about half of what a canvas writes. */
const encode = (rgba, n) => {
	const bytes = rgba.every((v, i) => i % 4 !== 3 || v === 255) ? 3 : 4, line = n * bytes;
	const raw = Buffer.from(rgba.filter((_, i) => bytes === 4 || i % 4 !== 3));
	const paeth = (a, b, c) => { const [p, q, r] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)]; return p <= q && p <= r ? a : q <= r ? b : c; };
	const guesses = [() => 0, (a) => a, (_, b) => b, (a, b) => (a + b) >> 1, paeth];
	const rows = Array.from({ length: n }, (_, y) => {
		const tries = guesses.map((guess, type) => Buffer.from([type, ...Array.from({ length: line }, (_, x) => {
			const at = y * line + x, left = x >= bytes ? raw[at - bytes] : 0, up = y > 0 ? raw[at - line] : 0;
			return (raw[at] - guess(left, up, x >= bytes && y > 0 ? raw[at - line - bytes] : 0)) & 255;
		})]));
		const cost = (row) => row.reduce((sum, v, x) => sum + (x === 0 ? 0 : Math.min(v, 256 - v)), 0);
		return tries.reduce((best, row) => (cost(row) < cost(best) ? row : best));
	});
	const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length), body.copy(out, 4), out.writeUInt32BE(crc32(body), body.length + 4); return out; };
	const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, bytes === 4 ? 6 : 2, 0, 0, 0]);
	head.writeUInt32BE(n, 0), head.writeUInt32BE(n, 4);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
};
/** Drawn eight times as large and averaged down: the fine noise Chrome puts in a gradient goes, and a PNG of it is half the size. */
const render = async (svg, size, file) => {
	const pixels = Buffer.from(await tab.evaluate(`(async () => {
		const img = new Image(), n = ${size}, k = Math.min(8, 4096 / n);
		img.src = ${JSON.stringify(`data:image/svg+xml;base64,${Buffer.from(svg.replace("<svg ", `<svg width="${size}" height="${size}" `)).toString("base64")}`)};
		await img.decode();
		const canvas = (m) => Object.assign(document.createElement("canvas"), { width: m, height: m }), big = canvas(n * k).getContext("2d", { willReadFrequently: true }), to = new Uint8Array(n * n * 4);
		big.drawImage(img, 0, 0, n * k, n * k);
		for (let y = 0; y < n; y++) {
			const from = big.getImageData(0, y * k, n * k, k).data;
			for (let x = 0; x < n; x++) {
				const sum = [0, 0, 0, 0];
				for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) { const at = (v * n * k + x * k + u) * 4, a = from[at + 3]; sum[3] += a; for (let c = 0; c < 3; c++) sum[c] += from[at + c] * a; }
				for (let c = 0; c < 3; c++) to[(y * n + x) * 4 + c] = sum[3] === 0 ? 0 : Math.round(sum[c] / sum[3]);
				to[(y * n + x) * 4 + 3] = Math.round(sum[3] / (k * k));
			}
		}
		return new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result.slice(r.result.indexOf(",") + 1)); r.readAsDataURL(new Blob([to])); });
	})()`), "base64");
	const png = encode(pixels, size);
	writeFileSync(join(resources, file), png);
	console.log(`${file} ${png.length} bytes`);
};
writeFileSync(join(assets, "logo.svg"), oneColour("#1a1a1a", "logo-dark.svg"));
writeFileSync(join(assets, "logo-dark.svg"), oneColour("#f0f6fc", "logo.svg"));
writeFileSync(join(resources, "favicon.svg"), small);
await render(small, 32, "favicon-32.png");
// a Mac's icon: the tile is 824 of 1024 px, and its shadow falls in the margin
await render(large(TILE, "-12.14 -12.14 124.28 124.28"), 1024, "icon.png");
// a phone's: no tile of its own; seen a little wider than the tile, so that the mark is within the middle 80%, which no phone cuts
await render(large("M-10 -10H110V110H-10Z", "-3 -3 106 106"), 512, "icon-maskable.png");
await tab.close();
await chrome.close();
