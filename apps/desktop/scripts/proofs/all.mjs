// Every proof, one after the other; the exit code is the verdict. The ones named here open windows.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const failed = ["shell-env", "two-hosts", "app", "files", "ends", "browser", "pages", "outside", "signin", "browser-tool", "browser-acts", "browser-live", "walk", "annotate", "switch", "pagetab", "sitetab", "startfield", "terminal", "beside", "overlay"].filter((name) => {
	console.log(`\n== ${name}`);
	return spawnSync(process.execPath, [fileURLToPath(new URL(`./${name}.mjs`, import.meta.url))], { stdio: "inherit", timeout: 300_000 }).status !== 0;
});
console.log(failed.length === 0 ? "\nall proofs pass" : `\nfailed: ${failed.join(", ")}`);
process.exitCode = failed.length === 0 ? 0 : 1;
