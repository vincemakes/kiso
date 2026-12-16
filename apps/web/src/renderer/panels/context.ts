import { createContext, useContext } from "react";
import type { What } from "../state/sides.js";

/** Opening a tab of the Workbench from anywhere: a chip or a link in the stream, a row in the rail. */
export const OpenContext = createContext<(what: What) => void>(() => undefined);
export const useOpenTab = (): ((what: What) => void) => useContext(OpenContext);
