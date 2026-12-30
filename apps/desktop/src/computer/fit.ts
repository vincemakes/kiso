/** The size of a look's picture for the model that reads it (ADR-0073): its pixels must be the model's, or a point lands off. */

/** the helper's `budget` on `look` (its cell limit kept): `edge`, the long edge at most; `short`, the short edge at most */
export type Budget = { readonly edge: number; readonly short: number };
/** a short edge no tile model shrinks further (OpenAI's tiles fit the short side to 768 unasked) */
const SAFE: Budget = { edge: 1568, short: 768 };
/** vouched for, with its docs read: Claude, whose resize rule the helper's own budget already meets. Any other model, a gateway among
 *  them, gets the safe budget: a wrong entry here would cost a misplaced point, a missing one only resolution. */
const VOUCHED = (m: { readonly kind: string; readonly model: string }): boolean => m.kind === "anthropic" && /^claude-/i.test(m.model);
/** what a look sends: nothing for a vouched model (the helper's default), else the safe budget; no model known is not vouched for */
export const budgetFor = (m: { readonly kind: string; readonly model: string } | undefined): Budget | undefined => (m !== undefined && VOUCHED(m) ? undefined : SAFE);
