import { fmt, t } from "../i18n/index.js";

/** What a door's refusal says to the person: the host's own words, else a sentence, never a bare status code (finding #53). */
export const said = (status: number, words?: string): string => (words !== undefined && words !== "" ? words : status === 404 ? t.doorMissing : fmt(t.doorFailed, { status }));

/** The session client's `fetch`: a refusal with nothing in it (a door this host does not have) gets a sentence, where the client would write "HTTP 404". */
export const worded: typeof fetch = async (input, init) => {
	const r = await fetch(input, init);
	if (r.status < 400 || (await r.clone().text()) !== "") return r;
	return new Response(JSON.stringify({ code: "internal", message: said(r.status) }), { status: r.status, headers: { "content-type": "application/json" } });
};
