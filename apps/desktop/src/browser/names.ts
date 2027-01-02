import type { BrowserNames } from "@vincemakes/kiso-browser/host";

/** Kiso's names in the browser package's sentences and partitions (ADR-0075): main and the host process pass the same. */
export const KISO: BrowserNames = { product: "Kiso", pane: "the Browser tab", partitions: { person: "kiso-person", output: "kiso-output-", agent: "kiso-agent-", site: "kiso-site-" } };
