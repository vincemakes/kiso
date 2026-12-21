/** Where a Work is compacted, and what is said when a compaction was not kept. */
export const compaction = {
	compactAt: "Compact at",
	compactAuto: "Auto", compactMax: "Max", compactCustom: "Custom…",
	compactRange: "{min} – {max}", compactOut: "Between {min} and {max}.",
	compactSet: "Set", compactNext: "Compacts with your next message",
	compactLowered: "Your {n} is past this model's Max.",
	compactRaised: "Your {n} is under this model's least.",
	compactCost: "Lower costs less; higher keeps more word for word.",
	compactAll: "Applies to all conversations.",
	compactAssumed: "This model states no window; {window} is assumed.",
	compactDiscarded: "Compaction discarded — the checkpoint did not shrink the context (~{pre} → ~{post}; it wrote ~{wrote})",
	compactFailed: "Compaction failed — the context is unchanged",
	compactCleared: "Cleared old tool output and thinking after a {pause} pause: about {pre} to {post} tokens",
	compactClearedOutput: "Cleared old tool output after a {pause} pause: about {pre} to {post} tokens",
};
