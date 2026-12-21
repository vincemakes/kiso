/**
 * The transport probe: when a request was sent, when its response headers
 * came back (with the status and the provider's request id), when the
 * first byte of the body arrived, and when each SSE comment line (a
 * keep-alive) did. Observation only — the bytes reach the SDK unchanged,
 * nothing is added to the wire, and nothing here enters the event stream.
 *
 * The runtime's request tracer hangs a callback on the per-call options
 * under `Symbol.for("kiso.transport-probe")`, and its idle guard, which
 * counts a keep-alive as a sign of life, hangs its own in front and passes
 * every mark on; an adapter with neither above it sees no callback and fetches exactly as before. The same file
 * lives in provider-openai-responses (a twin: neither package depends on
 * the other, and core carries no transport types).
 */

export const TRANSPORT_PROBE: unique symbol = Symbol.for("kiso.transport-probe") as never;

export type TransportMark =
	| { readonly kind: "sent" }
	| { readonly kind: "headers"; readonly status: number; readonly requestId?: string }
	| { readonly kind: "first_byte" }
	| { readonly kind: "keepalive" };

export type TransportProbe = (mark: TransportMark) => void;

/** The probe the caller hung on the options, if any. */
export function probeOf(options: object): TransportProbe | undefined {
	const p = (options as { [TRANSPORT_PROBE]?: unknown })[TRANSPORT_PROBE];
	return typeof p === "function" ? (p as TransportProbe) : undefined;
}

/** The response headers that name the request on the provider's side, first match wins. */
const REQUEST_ID_HEADERS = ["x-request-id", "request-id", "x-ds-request-id", "x-amzn-requestid", "cf-ray"];

export function requestIdOf(headers: Headers): string | undefined {
	for (const name of REQUEST_ID_HEADERS) {
		const v = headers.get(name);
		if (v !== null && v !== "" && v.length <= 200) return v;
	}
	return undefined;
}

/** An SSE comment line inside a chunk: a ":" right after a line break (the spec's keep-alive). A chunk that starts with ":" is
 *  one only when the previous chunk ended a line. */
const COMMENT_LINE = /\n:/g;

const tell = (probe: TransportProbe, mark: TransportMark): void => {
	try {
		probe(mark);
	} catch {
		// a probe that throws never breaks the request
	}
};

/** A fetch that reports the marks to `probe()` (read at call time) and is otherwise `base`: the same arguments go to `base`
 *  untouched (URL, headers, body, signal, dispatcher), and with no probe on the call its response is returned as it came. */
export function probedFetch(base: typeof fetch, probe: () => TransportProbe | undefined): typeof fetch {
	return async (input, init) => {
		const p = probe();
		if (p === undefined) return base(input, init);
		tell(p, { kind: "sent" });
		const response = await base(input, init);
		const id = requestIdOf(response.headers);
		tell(p, { kind: "headers", status: response.status, ...(id !== undefined ? { requestId: id } : {}) });
		if (response.body === null) return response;
		let first = true;
		let atLineStart = true;
		const decoder = new TextDecoder();
		const watch = new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				if (first && chunk.byteLength > 0) {
					first = false;
					tell(p, { kind: "first_byte" });
				}
				const text = decoder.decode(chunk, { stream: true });
				const comments = (atLineStart && text.startsWith(":") ? 1 : 0) + (text.match(COMMENT_LINE)?.length ?? 0);
				for (let i = 0; i < comments; i++) tell(p, { kind: "keepalive" });
				if (text.length > 0) atLineStart = text.endsWith("\n");
				controller.enqueue(chunk);
			},
		});
		// the same response in every other respect: each chunk is forwarded as it arrives (nothing is held), a cancel by the reader
		// reaches the original body (and so the connection), and the fields the constructor cannot set are carried over
		const watched = new Response(response.body.pipeThrough(watch), { status: response.status, statusText: response.statusText, headers: response.headers });
		for (const key of ["url", "redirected", "type"] as const) Object.defineProperty(watched, key, { value: response[key] });
		return watched;
	};
}
