/** What `GET /desk/update` answers: what kiso web knows about a newer release of itself. Nothing here is ever a secret. */
export interface UpdateReply {
	/** the version of this host, the one it was started with; `build`: its page's entry script then and on disk now (one release, two builds) */
	readonly current: string; readonly build?: { readonly started: string | null; readonly now: string | null };
	/** the version in the package folder now, read for this answer; null when it cannot be read, and not sent by a host before 0.62 */
	readonly installed?: string | null;
	/** the newest release the registry reported (the last answer it gave), or null when it never answered */
	readonly latest: string | null;
	/** `latest` is newer than `current` */
	readonly newer: boolean;
	/** the person closed the pill for `latest` */
	readonly hidden: boolean;
	/** the check is on: neither KISO_NO_UPDATE_CHECK=1 nor the Settings switch has turned it off */
	readonly enabled: boolean;
	/** it is off because of the environment variable, so the Settings switch cannot turn it on */
	readonly locked: boolean;
	/** when the registry last answered, epoch ms, or null */
	readonly checkedAt: number | null;
}

/** Whether `latest` is a newer release than `current`: three numeric parts; a prerelease of the same numbers is not newer; what cannot be read is never newer. */
export function isNewer(current: string, latest: string): boolean {
	const parse = (v: string): number[] | null => {
		const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v.trim());
		return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
	};
	const a = parse(current);
	const b = parse(latest);
	if (a === null || b === null) return false;
	for (let i = 0; i < 3; i += 1) {
		if (b[i]! > a[i]!) return true;
		if (b[i]! < a[i]!) return false;
	}
	return false;
}

/** The page and the host that serves it are two releases: the host was not restarted after an upgrade, or the page was open before it was; null when they are one. */
export const apart = (page: string, host: string): "restart" | "reload" | null => (page === host ? null : isNewer(page, host) ? "reload" : "restart");

/** The release a restart of the host would start: newer than the one running, and not behind the newest known. `page` counts too, as it came out of the same package folder (and a host before 0.62 tells nothing else). */
export const ready = (u: UpdateReply, page: string): string | null =>
	[u.installed, page].find((v): v is string => typeof v === "string" && isNewer(u.current, v) && (u.latest === null || !isNewer(v, u.latest))) ?? null;
