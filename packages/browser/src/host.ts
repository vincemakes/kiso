/** The agent host's half: the `browser` tool the model is given, and what it says to main. No Electron is reached from here. */
export { BrowserTools, DESCRIPTION, PARAMETERS } from "./tool.js";
export type { BrowserWork, Extension, ToolContext, ToolResult } from "./host-types.js";
export type { BrowserCall, BrowserReply, Command, FromTools } from "./steps.js";
export type { BrowserNames } from "./names.js";
