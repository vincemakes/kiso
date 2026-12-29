import { annotate } from "./annotate.js";
import { apps } from "./apps.js";
import { side } from "./side.js";

/** The strings of the card that shows what the model's browser saw, of the person's tab it opens, and of a step it asks for. */
export const pages = {
	annotate,
	...apps,
	side,
	askNoUndo: "This may not be undone.",
	pageOpen: "Open",
	pageOpenTip: "Open this page in your own tab",
	pageWide: "{n} wide",
	pageOf: "{at} of {all} · {wide}",
	pageUnfold: "Show the pictures larger",
	pageFold: "Fold",
	pagePrev: "The picture before",
	pageNext: "The next picture",
	pageNoPicture: "Kiso took no picture at this look.",
	pageBad: { errors: ["{n} console error", "{n} console errors"], failed: ["{n} failed request", "{n} failed requests"], refused: ["{n} refused address", "{n} refused addresses"] } as Readonly<Record<"errors" | "failed" | "refused", readonly [string, string]>>,
	pageBadTitle: { errors: "Console errors", failed: "Failed requests", refused: "Refused by Kiso" },
	pageEnded: "Its server has ended. Start it again to open this page.",
	pageGone: "{file} is no longer in the folder.",
	pageHidden: "Kiso took a secret out of this address, so it cannot open it. Open it from the address bar.",
	pageNotHere: "Only the desktop app can open this address.",
	pageUnasked: "Kiso did not answer. Try again.",
	pageAnew: "Loaded anew in your own tab, with your own cookies. It may differ from what Kiso saw.",
	fileAnew: "Loaded anew in your own tab. It may differ from what Kiso saw.",
} as const;
