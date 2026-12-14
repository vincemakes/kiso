/** This process is a delegated child (the subagent extension sets its depth). */
export const delegatedChild = (): boolean => (Number.parseInt(process.env.KISO_SUBAGENT_DEPTH ?? "0", 10) || 0) >= 1;
