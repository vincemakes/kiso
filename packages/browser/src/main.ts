/** Electron main's half: the person's and the model's tabs, their partitions and proxy, and the model's pages. */
export { BrowserTabs, isSite, type Tab } from "./tabs.js";
export { ModelPages } from "./pages.js";
export { noCertificate } from "./outside.js";
export { plain, waitsOn } from "./live.js";
export { stakes, type Facts } from "./stakes.js";
/** what the person's comments on a page are cleaned and read with (Kiso's annotate.ts) */
export { cleaner, keptAddress } from "./redact.js";
export { inTime, READ_FIELDS, secretsIn } from "./script.js";
export type { Go, Owner, Rect, TabEvent } from "./events.js";
export type { BrowserCall, BrowserReply, Command, FromTools } from "./steps.js";
