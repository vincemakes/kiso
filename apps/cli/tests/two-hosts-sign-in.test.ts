import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, utimesSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHATGPT } from "../src/auth/oauth/chatgpt.js";
import { getCredential, setCredential } from "../src/auth/credentials.js";

/**
 * One sign-in renewed by two real processes over one home (the terminal, kiso web, the desktop app). The token service is a local one
 * that rotates: a refresh token it has taken is refused.
 */
const dist = (path: string): string => new URL(`../dist/${path}`, import.meta.url).href;
const children: ChildProcess[] = [];
const servers: Server[] = [];
afterEach(() => {
	for (const c of children.splice(0)) c.kill("SIGKILL");
	for (const s of servers.splice(0)) (s.closeAllConnections(), s.close());
});

function node(code: string, env: Record<string, string> = {}): { readonly child: ChildProcess; readonly done: Promise<string> } {
	const child = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
	children.push(child);
	let out = "";
	child.stdout!.on("data", (d) => (out += d));
	child.stderr!.on("data", (d) => (out += d));
	return { child, done: new Promise((r) => child.once("close", () => r(out.trim()))) };
}
const until = async (what: () => boolean): Promise<void> => {
	for (let i = 0; i < 500 && !what(); i++) await new Promise((r) => setTimeout(r, 20));
	expect(what()).toBe(true);
};

describe("a ChatGPT sign-in renewed by two processes", () => {
	const jwt = (n: number): string => `h.${Buffer.from(JSON.stringify({ [CHATGPT.jwtClaimPath]: { chatgpt_account_id: "acct" }, n })).toString("base64url")}.s`;

	/** A token service that takes each refresh token once, `slow` ms after the request came. */
	async function service(slow: number): Promise<{ readonly url: string; readonly asked: string[] }> {
		const asked: string[] = [];
		let good = "R0";
		const server = createServer((req, res) => {
			let body = "";
			req.on("data", (d) => (body += d));
			req.on("end", () => {
				const given = new URLSearchParams(body).get("refresh_token") ?? "";
				asked.push(given);
				setTimeout(() => {
					if (res.destroyed) return; // whoever asked is gone: nothing was given out
					if (given !== good) return void res.writeHead(400).end("refresh_token_reused");
					good = `R${asked.length}`;
					res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: jwt(asked.length), refresh_token: good, expires_in: 3600 }));
				}, slow);
			});
		});
		servers.push(server);
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/token`, asked };
	}
	function signedIn(): string {
		const home = mkdtempSync(join(tmpdir(), "kiso-two-auth-"));
		setCredential("chatgpt", { type: "oauth", access: "A0", refresh: "R0", expires: Date.now() + 1000, accountId: "acct", savedAt: 1 }, join(home, "auth.json"));
		return home;
	}
	const renew = (home: string, url: string): ReturnType<typeof node> =>
		node(
			`import { ensureFresh } from ${JSON.stringify(dist("auth/refresh.js"))};
import { chatgptFlow } from ${JSON.stringify(dist("auth/oauth/chatgpt.js"))};
try { console.log((await ensureFresh("chatgpt", chatgptFlow, undefined, Date.now(), ${JSON.stringify(url)})).refresh); } catch (e) { console.log("FAILED " + e.message); }`,
			{ KISO_HOME: home },
		);

	it("the service is asked once, however slow, and both go on with what it gave", async () => {
		const home = signedIn();
		const { url, asked } = await service(2500);
		const first = renew(home, url);
		await until(() => asked.length === 1);
		// the lock names its holder and has no age: one that looks an hour old is still not taken from a process that lives
		const hourAgo = new Date(Date.now() - 3_600_000);
		for (const f of readdirSync(home).filter((f) => f.endsWith(".lock"))) utimesSync(join(home, f), hourAgo, hourAgo);
		const second = renew(home, url);
		expect(await Promise.all([first.done, second.done])).toEqual(["R1", "R1"]);
		expect(asked).toEqual(["R0"]);
		expect(getCredential("chatgpt", join(home, "auth.json"))).toMatchObject({ refresh: "R1" });
	});

	it("a process killed while it renews does not stop the next one", async () => {
		const home = signedIn();
		const { url, asked } = await service(1000);
		const first = renew(home, url);
		await until(() => asked.length === 1);
		first.child.kill("SIGKILL");
		await first.done;
		expect(await renew(home, url).done).toBe("R2");
		expect(getCredential("chatgpt", join(home, "auth.json"))).toMatchObject({ refresh: "R2" });
	});

	it("a login made while another process renews is what the waiting one uses, and it is not written over", async () => {
		const home = signedIn();
		const { url, asked } = await service(1500);
		const first = renew(home, url);
		await until(() => asked.length === 1);
		const second = renew(home, url);
		setCredential("chatgpt", { type: "oauth", access: "NEW", refresh: "RN", expires: Date.now() + 3_600_000, accountId: "acct", savedAt: 2 }, join(home, "auth.json"));
		expect(await Promise.all([first.done, second.done])).toEqual(["RN", "RN"]);
		expect(asked).toEqual(["R0"]);
		expect(getCredential("chatgpt", join(home, "auth.json"))).toMatchObject({ refresh: "RN" });
	});
});
