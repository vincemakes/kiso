// Finding #55, from the page's own module: each Work has its own right side. A Work never seen has the rail open and no panel (a phone's
// rail starts closed); a panel, its width, the rail's choice and what was chosen inside the panel belong to one Work; a deleted Work goes.
import { checker } from "./lib.mjs";
import { closedPanel, dropSides, keptInside, openedIn, railKey, railShut, sideOf, widened, withSide } from "../../dist/renderer/state/sides.js";
import { slotOf } from "../../dist/renderer/state/workcache.js";

const { check, verdict } = checker("sides");
const A = slotOf(null, "a"), B = slotOf(null, "b"), C = slotOf("other", "a");
let m = new Map();
const at = (slot) => sideOf(m, slot, false);
const go = (slot, f) => (m = withSide(m, slot, false, f));
check(at(A).panel === null && at(A).rail && !sideOf(m, A, true).rail, "a Work never seen: the rail open, no panel; on a phone the rail starts closed");
go(A, openedIn("term", null));
check(at(A).panel?.kind === "term" && at(B).panel === null && at(B).rail, "a panel opened in A: B still shows only the rail");
go(B, openedIn("files", null));
go(A, widened);
check(at(A).panel?.mode === "full" && at(B).panel?.kind === "files" && at(B).panel?.mode === "half", "B's own panel; A's full width is A's");
go(A, keptInside({ web: null, term: "task-1", dir: "src", file: "src/a.ts", seen: 1 }));
check(at(A).inside?.term === "task-1" && at(B).inside === null, "the tab and the file chosen inside A's panel are A's");
go(A, openedIn("web", "http://localhost:5173/"));
check(at(A).panel?.mode === "full" && at(A).panel?.asked === 2 && at(A).inside?.term === "task-1", "another panel asked for in A keeps A's width and choices; each request is counted once");
go(A, railKey);
check(at(A).panel === null && at(A).inside === null && at(A).rail && at(B).panel?.kind === "files", "the overview key closes A's panel and gives A the rail; B's panel stays");
go(A, railKey);
check(!at(A).rail && at(B).rail, "the rail closed in A stays open in B");
go(B, closedPanel);
check(at(B).panel === null && at(B).rail, "closing B's panel gives B its rail");
check(at(C).panel === null && at(C).rail, "a Work of the same id in another folder is another Work");
go(B, railShut);
const before = m;
m = dropSides(m, [B, slotOf(null, "never")]);
check(!m.has(B) && m.has(A) && at(B).rail && dropSides(m, [slotOf(null, "never")]) === m && before.has(B), "a deleted Work's entry is dropped; one never seen comes back fresh");
verdict();
