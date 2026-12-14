/**
 * E3 — the request-surface script's declaration (consumed by the runtime
 * test suite, which drives the default composition exactly as the CLI
 * builds it — the R7 star gate). The script itself stays plain .mjs:
 * this sidecar only lets tsc typecheck the import.
 */

export interface RentParts {
	base?: string;
	/** RG-F2: the generated tool table's text */
	table?: string;
	appends?: readonly { name: string; text: string }[];
}

export interface RentLine {
	surface: string;
	chars: number;
	estTokens: number;
}

export interface CompositionParts {
	base: string;
	tools: readonly import("@vincemakes/kiso-core").Tool<any>[];
	/** the CLI's routing rows (CODING_TOOL_RULES), as the session receives them */
	toolRules: ReadonlyArray<{ readonly tool: string; readonly line: string }>;
	/** ADR-0063 M1: both coding hosts register the runtime's recall tool */
	recall: boolean;
	extensions: readonly { name: string; systemPrompt?: { append: string } }[];
}

export function defaultCompositionParts(options?: { home?: string }): Promise<CompositionParts>;

export function predictDefaultRentLedger(model: string, options?: { home?: string }): Promise<RentLine[]>;

/** TUI2-R3v2 ③ (the safer-options seam, adjudicated 2026-08-18) — the
 *  SIDE-QUERY arm. A side query sends its own short system prompt and
 *  nothing else: no extension appends, no tools. Synchronous because
 *  there is no composition to resolve.
 *
 *  AMENDED by finding R3v2-F1: the caller's prompt is now a firm
 *  format contract and its output ceiling is 1500 (was 500, which
 *  truncated the reply mid-JSON). Neither changes this signature — the
 *  ledger is computed from the prompt passed in, and an output ceiling
 *  is not rent. See the .mjs for the full amendment. */
export function predictSideQueryRentLedger(model: string, systemPrompt: string): RentLine[];

/** Plan A (rev 2): per-surface differences between two ledgers, both
 *  directions — the ratchet's comparison. */
export function diffLines(
	before: readonly { surface: string; chars: number }[],
	after: readonly { surface: string; chars: number }[],
): { surface: string; from: number | null; to: number | null; kind: "appeared" | "grew" | "shrank" | "vanished" }[];

/** ADR-0065 Amendment 1: what the ledger and the wire fixture put where the prompt names the note folder. */
export const MEMORY_DIR_STAND_IN: string;
