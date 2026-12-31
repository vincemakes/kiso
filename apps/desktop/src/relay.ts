/** Kiso's notice relay (services/push-relay, ADR-0074 § 5): the app names it to its host, so a phone paired with this Mac gets notices. */
export const RELAY = "https://relay.kiso.work";

/** The host's environment with the relay, unless the person named one (or none: an empty KISO_PUSH_RELAY turns notices off). */
export const withRelay = (env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> =>
	env["KISO_PUSH_RELAY"] === undefined ? { ...env, KISO_PUSH_RELAY: RELAY } : { ...env };
