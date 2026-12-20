import type { ProfileRow, SettingsReply } from "../../shared/settings.js";
import { t } from "../i18n/index.js";

/** The channel a model is reached through, in words: a name only where the provider's id or its host is plainly theirs, else the host. */
export function channelOf(from: string): string {
	const host = from.replace(/:\d+$/, "").toLowerCase();
	const known = Object.keys(t.providers).find((k) => k === host || (k.includes(".") && host.endsWith(`.${k}`)));
	return known === undefined ? from.replace(/^api\./, "") : t.providers[known]!;
}

/** A model's name without its maker's prefix. */
export const shortModel = (id: string): string => id.split("/").pop() || id;

export interface Shown {
	readonly p: ProfileRow;
	readonly name: string;
	readonly channel: string;
	/** another row reads the same, though the two differ: the profile's name tells them apart */
	readonly alias: boolean;
}

/** The models as a person picks them: one row for profiles that are the same in all but their names (the one in use, else the shortest name). */
export function shownModels(s: SettingsReply): readonly Shown[] {
	const used = s.profiles.find((p) => p.name === s.profile);
	const rows = s.profiles.filter((p) => p.name === (p.same === used?.same ? used.name : p.same)).map((p) => ({ p, name: shortModel(p.model), channel: channelOf(p.from) }));
	return rows.map((r) => ({ ...r, alias: rows.some((o) => o !== r && o.name === r.name && o.channel === r.channel) }));
}
