// Kiso Computer Use.app (ADR-0071), built from helper/ with the system's Swift compiler: one program, no library of anyone else's.
// `node scripts/helper.mjs <dir> [pins.json]` builds it alone, signed ad hoc, for the proofs; `npm run app` builds it into Kiso.app and
// signs it with the app.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("../helper", import.meta.url));
export const HELPER_ID = "work.kiso.desktop.computer";
const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const plist = (entries) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>${Object.entries(entries).map(([k, v]) => `<key>${k}</key>${v === true ? "<true/>" : `<string>${v}</string>`}`).join("")}</dict></plist>\n`;

/** Builds `<into>/Kiso Computer Use.app`, unsigned. */
export function buildHelper(into, version) {
	const app = join(into, "Kiso Computer Use.app");
	rmSync(app, { recursive: true, force: true });
	const [macos, resources] = ["MacOS", "Resources"].map((d) => join(app, "Contents", d));
	for (const d of [macos, resources]) mkdirSync(d, { recursive: true });
	const work = mkdtempSync(join(tmpdir(), "kiso-helper-build-"));
	const sources = readdirSync(join(here, "src")).filter((f) => f.endsWith(".swift")).map((f) => join(here, "src", f));
	// Kiso's own icon, so that the person finds it in System Settings' lists; a new icon is a new bundle, so a new cdhash
	const icons = join(work, "icon.iconset");
	mkdirSync(icons);
	for (const n of [16, 32, 128, 256, 512]) for (const x of [1, 2]) run("sips", ["-z", String(n * x), String(n * x), join(here, "../../web/resources/icon.png"), "--out", join(icons, `icon_${n}x${n}${x === 2 ? "@2x" : ""}.png`)]);
	run("iconutil", ["-c", "icns", icons, "-o", join(resources, "icon.icns")]);
	run("xcrun", ["swiftc", "-O", "-swift-version", "5", "-target", "arm64-apple-macos15", "-module-cache-path", join(work, "cache"), ...sources, "-o", join(macos, "Kiso Computer Use")]);
	writeFileSync(join(app, "Contents/Info.plist"), plist({ CFBundleIdentifier: HELPER_ID, CFBundleName: "Kiso Computer Use", CFBundleDisplayName: "Kiso Computer Use", CFBundleExecutable: "Kiso Computer Use", CFBundleIconFile: "icon", CFBundlePackageType: "APPL", CFBundleShortVersionString: version, CFBundleVersion: version, LSMinimumSystemVersion: "15.0", LSUIElement: true, NSPrincipalClass: "NSApplication" }));
	rmSync(work, { recursive: true, force: true });
	return app;
}

/** Signs the helper with `sign(path, extra)`, after `pins` (what `--pins` says of the Kiso.app around it) go in under its seal. */
export function signHelper(app, sign, pins) {
	writeFileSync(join(app, "Contents/Resources/peer.json"), `${JSON.stringify(pins)}\n`);
	sign(app, ["--identifier", HELPER_ID]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const into = process.argv[2];
	if (into === undefined) throw new Error("node scripts/helper.mjs <folder>");
	const app = buildHelper(into, "0.0.0");
	signHelper(app, (path, extra) => run("codesign", ["--force", "--sign", "-", "--options", "runtime", ...extra, path]), process.argv[3] === undefined ? {} : JSON.parse(readFileSync(process.argv[3], "utf8")));
	console.log(app);
}
