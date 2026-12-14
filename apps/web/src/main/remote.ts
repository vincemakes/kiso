import type { IncomingHttpHeaders } from "node:http";

/**
 * The one remote address (ADR-0066): `kiso web --remote https://<machine>.<tailnet>.ts.net --remote-user <login>`. The listener
 * stays on 127.0.0.1; `tailscale serve` on this machine terminates TLS and passes requests on. What it sets is a second lock only:
 * any program here can reach the port and write the same headers, so a device's own cookie (auth.ts) is asked for on top.
 *
 * The proxy picks its target by the TLS name and passes the client's `Host` on as it came, so a device can write
 * `Host: 127.0.0.1:4317`. A request that carries a proxy's marks is therefore never taken for one made on this computer.
 */

export interface Remote {
	/** `https://<name>`: the one Origin, and by its name the one Host */
	readonly origin: string;
	readonly host: string;
	/** the tailnet login whose devices may ask */
	readonly login: string;
}

/** The address and login as the command was given them, or an Error that says what is wrong. Nothing is looked up or guessed. */
export function parseRemote(address: string, login: string | undefined): Remote {
	const url = URL.canParse(address) ? new URL(address) : null;
	if (url === null || url.protocol !== "https:" || !url.hostname.endsWith(".ts.net") || (address !== url.origin && address !== `${url.origin}/`)) throw new Error("--remote takes one address, https://<machine>.<tailnet>.ts.net, with no path");
	if (login === undefined || !/^[\x21-\x7e]+$/.test(login)) throw new Error("--remote needs --remote-user <login>: the tailnet login whose devices may ask, as `tailscale status` shows it");
	return { origin: url.origin, host: url.host, login };
}

/** Where a request comes from: this computer, the remote address, or refused, with the reason. Each check stands alone. */
export function cameFrom(remote: Remote, headers: IncomingHttpHeaders): "here" | "remote" | { readonly refused: string } {
	if (headers["tailscale-funnel-request"] !== undefined) return { refused: "public traffic is not served" };
	if (headers.host !== remote.host) return Object.keys(headers).some((name) => /^(tailscale-|x-forwarded|forwarded$)/.test(name)) ? { refused: "unknown Host" } : "here";
	if (headers["x-forwarded-proto"] !== "https") return { refused: "https only" };
	if (headers["tailscale-user-login"] !== remote.login) return { refused: "this tailnet login may not ask" };
	if (headers.origin !== undefined && headers.origin !== remote.origin) return { refused: "Origin not allowed" };
	if (headers.authorization !== undefined) return { refused: "no token is taken here" };
	return "remote";
}
