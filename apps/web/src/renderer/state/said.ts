import { fmt, t } from "../i18n/index.js";

/** What a door's refusal says to the person: the host's own words, else a sentence, never a bare status code (finding #53). */
export const said = (status: number, words?: string): string => (words !== undefined && words !== "" ? words : status === 404 ? t.doorMissing : fmt(t.doorFailed, { status }));
