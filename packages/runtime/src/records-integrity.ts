/** red step: the records integrity module's surface, without behaviour (the next commit implements it) */
import type { Event } from "@vincemakes/kiso-core";
import type { SessionRecord } from "./session-records.js";
export const SEMANTICS_VERSION = 1;
export const PROJECTION_RULE_VERSION = 1;
export type Identity = { readonly type: string };
export type FactState = Record<string, string>;
export interface ParsedFact { readonly pattern: string; readonly identity: Identity; readonly state: FactState; readonly intent: "revoke" | "revise" | null }
export type DerivedState = "active" | "retired" | "needs-revalidation" | "conflict";
export interface DerivedRecord { readonly record: SessionRecord; readonly fact?: ParsedFact; readonly state: DerivedState; readonly why?: string }
export interface DerivedRecords { readonly records: readonly DerivedRecord[]; readonly conflicts: ReadonlyMap<string, readonly string[]>; readonly ignored: readonly { readonly source: string; readonly target: string; readonly why: string }[] }
export const parseQuote = (_span: string): ParsedFact | null => null;
export const verifyRecord = (_r: Pick<SessionRecord, "text" | "authority" | "quote">): { readonly fact: ParsedFact } | { readonly unverified: string } => ({ unverified: "not implemented" });
export const deriveRecords = (events: readonly Event[]): DerivedRecords => ({ records: [], conflicts: new Map(), ignored: [] });
export const renderProjectionV1 = (_d: DerivedRecords, _cap: number): string => "";
export const stateDigest = (_e: readonly Event[], _cap: number): string => "";
export type RenderedProjection = { readonly semanticsVersion: number; readonly stateDigest?: string } | null;
export const planReprojection = (_e: readonly Event[], _r: RenderedProjection, _cap: number): { readonly kind: "none" } => ({ kind: "none" });
