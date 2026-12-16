import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { withOwnedDirLockSync } from "@vincemakes/kiso-runtime/internal";

/**
 * A small JSON file more than one host writes (the app and kiso web over one home). A change is a function of the file as it is under
 * the lock, so two hosts changing it at once keep both changes. Temp then rename (as the runtime's tenants are written): a reader, here
 * or in another process, sees the old file or the new one, never an empty or half-written one (finding #13).
 */
export class LockedFile<T extends object> {
	readonly #path: string;
	/** changes the disk refused: they hold for this process, and go out with the next save */
	#unsaved: ((now: T) => Partial<T>)[] = [];

	constructor(path: string) {
		this.#path = path;
	}

	read(): T {
		let saved = {} as T;
		try {
			saved = JSON.parse(readFileSync(this.#path, "utf8")) as T;
		} catch {
			// no file yet, or not one we wrote
		}
		return this.#unsaved.reduce((now, change) => ({ ...now, ...change(now) }), saved);
	}

	/** Set what `change` answers; it may be asked again, so it only reads what it is given. */
	change(change: (now: T) => Partial<T>): void {
		this.#unsaved.push(change);
		try {
			mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
			withOwnedDirLockSync(`${this.#path}.lock`, () => this.#save(), () => new Error("the file is being changed elsewhere"));
			this.#unsaved = [];
		} catch {
			// a read-only home, or a lock that will not go: the change holds in this process until a save succeeds
		}
	}

	#save(): void {
		const temp = `${this.#path}.${process.pid}.tmp`;
		try {
			writeFileSync(temp, `${JSON.stringify(this.read())}\n`, { mode: 0o600 });
			renameSync(temp, this.#path);
		} catch (e) {
			try {
				unlinkSync(temp);
			} catch {
				// no temp left to remove
			}
			throw e;
		}
	}
}

/** A map without one entry, or with that entry replaced. */
export const without = <V>(map: Readonly<Record<string, V>> | undefined, key: string, by?: V): Record<string, V> => {
	const { [key]: _, ...rest } = map ?? {};
	return by === undefined ? rest : { ...rest, [key]: by };
};
