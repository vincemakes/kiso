/**
 * The names a host sets, and nothing else of the sentences: its product's, in what the model reads ("Kiso read nothing of it"); its
 * pane's, where the person sees the model's page; and the in-memory partitions' (ADR-0075). They are set once, by `openBrowser` in main
 * and by `new BrowserTools` in the agent host, and read when a sentence is said. There is no default: a sentence said before they are set
 * throws, so no host speaks with another's words.
 */

export interface BrowserNames {
	/** in the sentences the model reads, as the one who refuses, reads and acts: "Kiso" */
	readonly product: string;
	/** where the person sees and takes the model's page, in those sentences: "the Browser tab" */
	readonly pane: string;
	/** in-memory partitions: the person's tab's, and the prefixes of a conversation's outputs', model tabs' and outside sites' */
	readonly partitions: { readonly person: string; readonly output: string; readonly agent: string; readonly site: string };
}

let kept: { product?: string; pane?: string; partitions?: BrowserNames["partitions"] } = {};

const word = (what: string, value: unknown): string => {
	if (typeof value !== "string" || value.trim() === "" || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`the browser's ${what} is a word of one line`);
	return value;
};
const same = (what: string, was: string | undefined, now: string): void => {
	if (was !== undefined && was !== now) throw new Error(`the browser's ${what} is set once: it is ${JSON.stringify(was)}`);
};

/** Sets the names: the product alone (the agent host) or all of them (main). Setting one again to another value throws. */
export function setNames(names: Pick<BrowserNames, "product"> | BrowserNames): void {
	const product = word("product", names.product);
	if (!("partitions" in names) && !("pane" in names)) return (same("product", kept.product, product), void (kept = { ...kept, product }));
	const full = names as Partial<BrowserNames>;
	const pane = word("pane", full.pane);
	const partitions = { person: word("person partition", full.partitions?.person), output: word("output partition", full.partitions?.output), agent: word("agent partition", full.partitions?.agent), site: word("site partition", full.partitions?.site) };
	const all = Object.values(partitions);
	// sign-ins stay in memory (ADR-0069 §5), and no two partitions can be one: the person's is never a conversation's, nor one prefix another's
	if (all.some((p) => p.startsWith("persist:"))) throw new Error("the browser's partitions are in memory: a name starting with persist: is refused");
	if (all.some((p, i) => all.some((q, j) => i !== j && q.startsWith(p)))) throw new Error("no partition name of the browser starts with another's");
	same("product", kept.product, product);
	same("pane", kept.pane, pane);
	for (const key of ["person", "output", "agent", "site"] as const) same(`${key} partition`, kept.partitions?.[key], partitions[key]);
	kept = { product, pane, partitions };
}

const unset = (what: string): never => {
	throw new Error(`the browser's ${what} is not set: a host sets its names first (openBrowser, new BrowserTools)`);
};
export const productName = (): string => kept.product ?? unset("product");
export const paneName = (): string => kept.pane ?? unset("pane");
export const partitionNames = (): BrowserNames["partitions"] => kept.partitions ?? unset("partitions");
