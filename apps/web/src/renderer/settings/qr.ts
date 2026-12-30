/**
 * A QR code for a phone's pairing text (ADR-0074 § 2): byte mode, level M, versions 1 to 10 (ISO/IEC 18004), the mask with the
 * lowest penalty. Nothing else is needed: the text is ASCII and under 214 bytes. `true` is a dark module; the page adds the quiet
 * zone. Proven against the standard's published values and read back by an independent reader (tests/web-phones.test.ts).
 */

/** level M: error-correction codewords per block, and blocks, for versions 1 to 10 */
const EC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];

/** modules left for data and error correction once the patterns are drawn */
const raw = (v: number): number => {
	const a = Math.floor(v / 7) + 2;
	return (16 * v + 128) * v + 64 - (v >= 2 ? (25 * a - 10) * a - 55 : 0) - (v >= 7 ? 36 : 0);
};
const dataCodewords = (v: number): number => Math.floor(raw(v) / 8) - EC[v - 1]! * BLOCKS[v - 1]!;

/** multiplication in GF(2^8) modulo x^8 + x^4 + x^3 + x^2 + 1 */
const mul = (x: number, y: number): number => {
	let z = 0;
	for (let i = 7; i >= 0; i--) z = ((z << 1) ^ ((z >>> 7) * 0x11d) ^ (((y >>> i) & 1) * x)) & 0xff;
	return z;
};

/** The Reed-Solomon remainder: `degree` error-correction codewords for `data`. */
export function remainder(data: readonly number[], degree: number): number[] {
	const divisor = new Array<number>(degree).fill(0);
	divisor[degree - 1] = 1;
	for (let i = 0, root = 1; i < degree; i++, root = mul(root, 2)) for (let j = 0; j < degree; j++) divisor[j] = mul(divisor[j]!, root) ^ (divisor[j + 1] ?? 0);
	const out = new Array<number>(degree).fill(0);
	for (const b of data) {
		const factor = b ^ out.shift()!;
		out.push(0);
		divisor.forEach((c, i) => (out[i]! ^= mul(c, factor)));
	}
	return out;
}

/** BCH codes of the format (level M, a mask) and the version */
export const formatBits = (mask: number): number => {
	let r = mask;
	for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
	return ((mask << 10) | r) ^ 0x5412;
};
export const versionBits = (v: number): number => {
	let r = v;
	for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
	return (v << 12) | r;
};

/** The codewords, error correction interleaved, for `bytes` at version `v`. */
export function codewords(bytes: Uint8Array, v: number): number[] {
	const bits: number[] = [];
	const put = (value: number, n: number): void => void Array.from({ length: n }, (_, i) => bits.push((value >>> (n - 1 - i)) & 1));
	put(4, 4), put(bytes.length, v < 10 ? 8 : 16), bytes.forEach((b) => put(b, 8));
	const room = dataCodewords(v) * 8;
	put(0, Math.min(4, room - bits.length)), put(0, (8 - (bits.length % 8)) % 8);
	for (let pad = 0xec; bits.length < room; pad ^= 0xec ^ 0x11) put(pad, 8);
	const data = Array.from({ length: bits.length / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));
	const total = Math.floor(raw(v) / 8), n = BLOCKS[v - 1]!, ec = EC[v - 1]!, short = Math.floor(total / n), shorts = n - (total % n);
	const blocks: number[][] = [];
	for (let i = 0, at = 0; i < n; i++) {
		const part = data.slice(at, (at += short - ec + (i < shorts ? 0 : 1)));
		blocks.push([...part, ...(i < shorts ? [-1] : []), ...remainder(part, ec)]);
	}
	return Array.from({ length: short + 1 }, (_, i) => blocks.map((b) => b[i]!)).flat().filter((c) => c !== -1);
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
	(x, y) => (x + y) % 2 === 0,
	(_, y) => y % 2 === 0,
	(x) => x % 3 === 0,
	(x, y) => (x + y) % 3 === 0,
	(x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
	(x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
	(x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
	(x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** The penalty of a drawn symbol (the standard's four rules; rule 3 as runs 1:1:3:1:1 beside four light modules). */
function penalty(m: readonly boolean[][]): number {
	const size = m.length, lines = [...m, ...m.map((_, x) => m.map((row) => row[x]!))].map((l) => l.map((d) => (d ? "1" : "0")).join(""));
	let p = 0;
	for (const l of lines) {
		for (const run of l.match(/0{5,}|1{5,}/g) ?? []) p += run.length - 2;
		p += 40 * (`0000${l}0000`.match(/(?=10111010000|00001011101)/g) ?? []).length;
	}
	for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) if (m[y]![x] === m[y]![x + 1] && m[y]![x] === m[y + 1]![x] && m[y]![x] === m[y + 1]![x + 1]) p += 3;
	const dark = lines.slice(0, size).join("").split("1").length - 1;
	return p + 10 * (Math.ceil(Math.abs(dark * 20 - size * size * 10) / (size * size)) - 1);
}

/** The modules for `text`, rows of columns. Throws past version 10 (213 bytes). */
export function qr(text: string): boolean[][] {
	const bytes = new TextEncoder().encode(text);
	const v = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find((n) => 4 + (n < 10 ? 8 : 16) + 8 * bytes.length <= dataCodewords(n) * 8);
	if (v === undefined) throw new Error("too long for a pairing code");
	const size = 4 * v + 17, m = Array.from({ length: size }, () => new Array<boolean>(size).fill(false)), fixed = m.map((r) => r.map(() => false));
	const set = (x: number, y: number, dark: boolean): void => void ((m[y]![x] = dark), (fixed[y]![x] = true));
	for (let i = 0; i < size; i++) set(6, i, i % 2 === 0), set(i, 6, i % 2 === 0);
	for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const)
		for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) if (cx + dx >= 0 && cx + dx < size && cy + dy >= 0 && cy + dy < size) set(cx + dx, cy + dy, ![2, 4].includes(Math.max(Math.abs(dx), Math.abs(dy))));
	const count = Math.floor(v / 7) + 2, step = Math.ceil((v * 4 + 4) / (count * 2 - 2)) * 2;
	const at = v === 1 ? [] : [6, ...Array.from({ length: count - 1 }, (_, i) => size - 7 - (count - 2 - i) * step)];
	for (const ay of at) for (const ax of at) if (!(ax === 6 && (ay === 6 || ay === at.at(-1))) && !(ay === 6 && ax === at.at(-1))) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
	const format = (mask: number): void => {
		const b = formatBits(mask), bit = (i: number): boolean => ((b >>> i) & 1) === 1;
		for (let i = 0; i < 6; i++) set(8, i, bit(i));
		set(8, 7, bit(6)), set(8, 8, bit(7)), set(7, 8, bit(8));
		for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
		for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
		for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
		set(8, size - 8, true);
	};
	format(0);
	if (v >= 7) for (let i = 0, b = versionBits(v); i < 18; i++) set(size - 11 + (i % 3), Math.floor(i / 3), ((b >>> i) & 1) === 1), set(Math.floor(i / 3), size - 11 + (i % 3), ((b >>> i) & 1) === 1);
	const words = codewords(bytes, v);
	for (let right = size - 1, i = 0; right >= 1; right -= right === 8 ? 3 : 2)
		for (let k = 0; k < size; k++)
			for (const x of [right, right - 1]) {
				const y = ((right + 1) & 2) === 0 ? size - 1 - k : k;
				if (!fixed[y]![x]) (m[y]![x] = i < words.length * 8 && ((words[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1), i++;
			}
	const data = m.map((r) => [...r]);
	const drawn = MASKS.map((f, mask) => {
		m.forEach((r, y) => r.forEach((_, x) => (m[y]![x] = fixed[y]![x] ? m[y]![x]! : data[y]![x]! !== f(x, y))));
		format(mask);
		return m.map((r) => [...r]);
	});
	return drawn.reduce((best, d) => (penalty(d) < penalty(best) ? d : best));
}
