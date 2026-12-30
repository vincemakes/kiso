/** The size of a look's picture for the model that reads it (ADR-0073): its pixels must be the model's, or a point lands off. */

export type Fit = { readonly long: number; readonly short: number };
/** a short edge no tile model shrinks further (OpenAI's tiles fit the short side to 768 unasked), within Claude's long edge */
const SAFE: Fit = { long: 1568, short: 768 };
/** vouched for, with its docs read: Claude, whose resize rule the helper's own fit already meets. Any other model, a gateway among them,
 *  gets the safe fit: a wrong entry here would cost a misplaced point, a missing one only resolution. */
const VOUCHED = (m: { readonly kind: string; readonly model: string }): boolean => m.kind === "anthropic" && /^claude-/i.test(m.model);
/** what a look sends: nothing for a vouched model (the helper's default), else the safe fit; no model known is not vouched for */
export const fitFor = (m: { readonly kind: string; readonly model: string } | undefined): Fit | undefined => (m !== undefined && VOUCHED(m) ? undefined : SAFE);
