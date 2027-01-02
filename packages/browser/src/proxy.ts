import { lookup } from "node:dns/promises";
import { BlockList, connect, createServer, isIP, type Server, type Socket } from "node:net";

/**
 * The proxy of a conversation's outside partition (ADR-0069 section 3): Chromium hands it every request of that partition, whatever the
 * name, loopback included. It takes only `CONNECT`, so only https and wss pass, and TLS stays end to end. It looks the name up itself,
 * refuses the name when any of its addresses is private, and connects to the very addresses it checked, each in turn, so that a second
 * lookup cannot rebind it. No Electron here (scripts/checks/outside.mjs).
 */

const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["2001::", 32], ["ff00::", 8]] as const) PRIVATE.addSubnet(net, bits, "ipv6");
const HEAD_BYTES = 8_192;
const KEPT = 20;
/** a server that has not answered the connection by then is given up */
export const CONNECT_MS = 10_000;

/** An IPv6 address's eight groups, or null. */
function groups(address: string): number[] | null {
	let text = address.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0]!;
	const four = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (four !== null) {
		const [a, b, c, d] = four.slice(1).map(Number) as [number, number, number, number];
		text = `${text.slice(0, four.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const [head = "", tail] = text.split("::");
	const front = head === "" ? [] : head.split(":");
	const back = tail === undefined || tail === "" ? [] : tail.split(":");
	const all = [...front, ...Array<string>(tail === undefined ? 0 : 8 - front.length - back.length).fill("0"), ...back].map((g) => parseInt(g, 16));
	return all.length === 8 && all.every((g) => g >= 0 && g <= 0xffff) ? all : null;
}

const four = (hi: number, lo: number): string => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** Whether a site of the model's may not reach this address: this computer, the home network, a multicast or reserved one. An IPv4
 *  address inside IPv6 (mapped, compatible, NAT64, 6to4) is judged as itself. What is not an address is private. */
export function isPrivate(address: string): boolean {
	const family = isIP(address.replace(/^\[|\]$/g, ""));
	if (family === 4) return PRIVATE.check(address, "ipv4");
	const g = family === 6 ? groups(address) : null;
	if (g === null) return true;
	const zero = (from: number, to: number): boolean => g.slice(from, to).every((x) => x === 0);
	if (zero(0, 5) && (g[5] === 0xffff || g[5] === 0)) return isPrivate(four(g[6]!, g[7]!));
	if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return isPrivate(four(g[6]!, g[7]!));
	if (g[0] === 0x2002) return isPrivate(four(g[1]!, g[2]!));
	return PRIVATE.check(address.replace(/^\[|\]$/g, ""), "ipv6");
}

/** A name of this computer or the home network by its form, whatever a resolver answers (a fake-IP one answers 198.18.x.x for all):
 *  localhost and its subdomains, and mDNS's `.local`. */
export const localName = (name: string): boolean => /(^|\.)(localhost|local)\.?$/i.test(name);

/** How a name is looked up and an address reached: the system's, unless a proof puts its own. */
export interface Dial {
	readonly lookup: (name: string) => Promise<readonly string[]>;
	readonly connect: (address: string, port: number) => Socket;
}
export const dialing: { current: Dial } = {
	current: { lookup: async (name) => (await lookup(name, { all: true, verbatim: true })).map(({ address }) => address), connect: (host, port) => connect({ host, port }) },
};

export class SiteProxy {
	/** the names refused since they were last taken, newest last */
	readonly refused: string[] = [];
	readonly #server: Server;
	/** every socket it holds, both ends of each tunnel: all of them go at the end */
	readonly #sockets = new Set<Socket>();

	constructor() {
		this.#server = createServer((client) => this.#serve(this.#held(client)));
	}

	#held(socket: Socket): Socket {
		this.#sockets.add(socket);
		socket.once("close", () => this.#sockets.delete(socket));
		return socket;
	}

	/** Listening on a random loopback port, which it answers. */
	start(): Promise<number> {
		return new Promise((resolve, reject) => {
			this.#server.once("error", reject);
			this.#server.listen(0, "127.0.0.1", () => resolve((this.#server.address() as { port: number }).port));
		});
	}

	/** No new connection, and every open tunnel is cut. */
	close(): void {
		this.#server.close();
		for (const socket of this.#sockets) socket.destroy();
	}

	#serve(client: Socket): void {
		let head = Buffer.alloc(0);
		client.on("error", () => client.destroy());
		const read = (chunk: Buffer): void => {
			head = Buffer.concat([head, chunk]);
			const end = head.indexOf("\r\n\r\n");
			if (end < 0 && head.length < HEAD_BYTES) return;
			client.off("data", read);
			const asked = /^CONNECT (\[[0-9a-f:.]+\]|[^\s:/[\]]+):(\d{1,5}) HTTP\/1\.[01]\r\n/i.exec(head.toString("latin1"));
			if (end < 0 || asked === null || Number(asked[2]) < 1 || Number(asked[2]) > 65_535) return void client.end("HTTP/1.1 405 Method Not Allowed\r\n\r\n");
			void this.#tunnel(client, asked[1]!.replace(/^\[|\]$/g, ""), Number(asked[2]), head.subarray(end + 4));
		};
		client.on("data", read);
	}

	async #tunnel(client: Socket, name: string, port: number, rest: Buffer): Promise<void> {
		const addresses = localName(name) ? [] : isIP(name) !== 0 ? [name] : await dialing.current.lookup(name).catch(() => []);
		if (addresses.length === 0 || addresses.some(isPrivate)) {
			this.refused.push(name);
			this.refused.splice(0, this.refused.length - KEPT);
			return void client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
		}
		this.#dial(client, addresses, port, rest);
	}

	/** The first of the checked addresses that connects, each in turn (an IPv6 one first on a Mac with no IPv6 route): only these. */
	#dial(client: Socket, addresses: readonly string[], port: number, rest: Buffer): void {
		if (client.destroyed) return;
		const [address, ...next] = addresses;
		const server = this.#held(dialing.current.connect(address!, port));
		let open = false;
		server.setTimeout(CONNECT_MS, () => !open && server.destroy(new Error("no answer")));
		const cut = (): void => void server.destroy();
		client.on("close", cut);
		server.on("error", () => (open ? client.destroy() : (client.off("close", cut), next.length > 0 ? this.#dial(client, next, port, rest) : client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"))));
		server.on("connect", () => {
			open = true;
			server.setTimeout(0);
			client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
			if (rest.length > 0) server.write(rest);
			client.pipe(server).pipe(client);
		});
	}
}
