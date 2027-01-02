// `npm run app`: builds release/mac-arm64/Kiso.app for Apple silicon, made hard for another program to borrow (ADR-0070), signed ad hoc
// or, given KISO_DESKTOP_SIGN_IDENTITY (an identity already in the keychain, never made or picked here), by that signer. The kiso packages go in as npm users get them: packed
// from this tree and installed, with what they need, into a folder of their own. Nothing is published, and nothing here is read by the
// root build. The root must be built first (`npm ci && npm run build` at the top of the repository).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildHelper, signHelper } from "./helper.mjs";

const here = fileURLToPath(new URL("..", import.meta.url));
const root = join(here, "../..");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const own = json(join(here, "package.json"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const said = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) + "";
const described = (path) => spawnSync("codesign", ["-dv", "--verbose=4", path], { encoding: "utf8" }).stderr;
const step = (text) => console.log(`[app] ${text}`);

for (const built of ["apps/web/out/renderer/index.html", "apps/web/dist/main/env.js"]) if (!existsSync(join(root, built))) throw new Error(`${built} is missing: run npm run build at the top of the repository first`);

// kiso-web and the kiso packages it needs, each by its own manifest
const folders = new Map(["packages", "apps", "extensions"].flatMap((tier) => readdirSync(join(root, tier)).map((name) => join(root, tier, name)).filter((dir) => existsSync(join(dir, "package.json"))).map((dir) => [json(join(dir, "package.json")).name, dir])));
const needed = new Set();
const need = (name) => {
	if (needed.has(name) || !folders.has(name)) return;
	needed.add(name);
	const { dependencies = {}, peerDependencies = {} } = json(join(folders.get(name), "package.json"));
	Object.keys({ ...dependencies, ...peerDependencies }).forEach(need);
};
need("@vincemakes/kiso-web");
Object.keys(own.dependencies).forEach(need); // what the app itself names
// and what it names from npm (the terminal's, ADR-0068), at the exact versions its manifest pins
const fromNpm = Object.fromEntries(Object.entries(own.dependencies).filter(([name]) => !name.startsWith("@vincemakes/")));

const staging = join(here, "staging");
rmSync(staging, { recursive: true, force: true });
mkdirSync(join(staging, "packs"), { recursive: true });
// the browser package is built against the Electron types installed here, so the root build does not build it (ADR-0075)
run(join(root, "node_modules/.bin/tsc"), ["-p", "packages/browser/tsconfig.build.json"], root);
step(`packing ${needed.size} kiso packages`);
const dependencies = { ...fromNpm, ...Object.fromEntries([...needed].map((name) => [name, `file:packs/${run("npm", ["pack", "--loglevel=error", "-w", name, "--pack-destination", join(staging, "packs")], root).trim().split("\n").at(-1)}`])) };

run(join(root, "node_modules/.bin/tsc"), ["-p", "tsconfig.build.json"], here);
cpSync(join(here, "src/terminal/page.html"), join(here, "dist/terminal/page.html"));
cpSync(join(here, "dist"), join(staging, "dist"), { recursive: true });
const { name, version, description, type, main } = own;
writeFileSync(join(staging, "package.json"), JSON.stringify({ name, version, description, type, main, author: "vincemakes", license: "MIT", private: true, dependencies }));
step("installing them with what they need");
run("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], staging);
const strangers = Object.entries(json(join(staging, "package-lock.json")).packages).filter(([path, p]) => path.includes("node_modules/@vincemakes/") && !String(p.resolved).startsWith("file:"));
if (strangers.length > 0) throw new Error(`not from this tree: ${strangers.map(([path]) => path).join(", ")}`);

// The background tasks' runner needs Node, and this app's Electron cannot run as Node (its fuse is off): a Node of its own, pinned, checked
// against the published sum and its publisher's signature, then signed as part of the app under its own identifier. It is not Kiso.
const NODE = { version: "22.24.0", sha256: "3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b", team: "HX7739G8FX" };
const tarball = join(homedir(), "Library/Caches/kiso-desktop", `node-v${NODE.version}-darwin-arm64.tar.gz`);
const sum = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
if (!existsSync(tarball) || sum(tarball) !== NODE.sha256) {
	step(`downloading Node ${NODE.version}`);
	mkdirSync(dirname(tarball), { recursive: true });
	const response = await fetch(`https://nodejs.org/dist/v${NODE.version}/node-v${NODE.version}-darwin-arm64.tar.gz`);
	if (!response.ok) throw new Error(`Node ${NODE.version}: ${response.status}`);
	writeFileSync(tarball, Buffer.from(await response.arrayBuffer()));
	if (sum(tarball) !== NODE.sha256) throw new Error(`${tarball}: not the published Node ${NODE.version}`);
}
run("tar", ["-xzf", tarball, "-C", staging, `node-v${NODE.version}-darwin-arm64/bin/node`]);
const node = join(staging, `node-v${NODE.version}-darwin-arm64/bin/node`);
run("codesign", ["--verify", "--strict", node]);
if (!described(node).includes(`TeamIdentifier=${NODE.team}`)) throw new Error(`${node}: not signed by Node's publisher`);

const electron = createRequire(import.meta.url).resolve("electron/package.json");
run(process.execPath, [join(electron, "../install.js")], here);
const release = join(here, "release");
rmSync(release, { recursive: true, force: true });
const { build, Platform, Arch } = createRequire(import.meta.url)("electron-builder");
const runner = "node_modules/@vincemakes/kiso-tools-node";
await build({
	projectDir: staging,
	targets: Platform.MAC.createTarget("dir", Arch.arm64),
	publish: "never",
	config: {
		appId: "work.kiso.desktop",
		productName: "Kiso",
		// one archive, checked as it is read; out of it only what another program reads by path: the terminal's native code, and the
		// tasks' runner, which the app's Node starts
		asar: true,
		asarUnpack: ["node_modules/node-pty/prebuilds/darwin-arm64/**", `${runner}/package.json`, `${runner}/dist/task-runner.js`, `${runner}/dist/process.js`, `${runner}/dist/journal-frame.js`],
		electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true },
		npmRebuild: false,
		electronVersion: json(electron).version,
		electronDist: join(electron, "../dist"),
		electronLanguages: ["en"],
		directories: { output: release },
		files: ["dist/**", "node_modules/**", "package.json", "!packs", "!node-v*/**", "!node_modules/node-pty/prebuilds/{darwin-x64,win32-*,linux-*}/**"],
		mac: { icon: join(here, "../web/resources/icon.png"), category: "public.app-category.developer-tools", identity: null, hardenedRuntime: false, gatekeeperAssess: false },
	},
});
const app = join(release, "mac-arm64/Kiso.app");
const resources = join(app, "Contents/Resources");
// Electron's own app, which runs whatever script it is given when the app's code is missing
rmSync(join(resources, "default_app.asar"), { force: true });
const archive = readFileSync(join(resources, "app.asar"));
const listed = JSON.parse(archive.subarray(16, 16 + archive.readUInt32LE(12)).toString());
const inArchive = (path) => path.split("/").reduce((dir, name) => dir?.files?.[name], listed) !== undefined;
// each by its entry: a kiso package by what its `exports` name (most have one "."), one from npm by its manifest
const entries = (name) => (name in fromNpm ? ["package.json"] : Object.values(json(join(folders.get(name), "package.json")).exports).map((e) => e.default.replace(/^\.\//, "")));
for (const name of Object.keys(own.dependencies)) if (!entries(name).every((file) => inArchive(join("node_modules", name, file)))) throw new Error(`${name} is not in the built app`);
if (!said("plutil", ["-extract", "ElectronAsarIntegrity", "json", "-o", "-", join(app, "Contents/Info.plist")]).includes("app.asar")) throw new Error("Info.plist holds no hash of the archive");
const unpacked = join(resources, "app.asar.unpacked");
for (const file of ["node_modules/node-pty/prebuilds/darwin-arm64/pty.node", `${runner}/dist/task-runner.js`]) if (!existsSync(join(unpacked, file))) throw new Error(`${file} is not out of the archive`);
// the runner runs out of the archive, so every file it imports must be out too
for (const [, file] of readFileSync(join(unpacked, runner, "dist/task-runner.js"), "utf8").matchAll(/from "\.\/([^"]+)"/g)) if (!existsSync(join(unpacked, runner, "dist", file))) throw new Error(`${runner}/dist/${file}, which the runner imports, is not out of the archive`);
// node-pty's tarball holds spawn-helper without its executable bit, and nothing of node-pty's sets it (ADR-0068, 3.1): set here, before
// the bundle is signed, and checked
const helper = join(unpacked, "node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper");
chmodSync(helper, 0o755);
if ((statSync(helper).mode & 0o111) !== 0o111) throw new Error(`${helper} is not executable`);
const ownNode = join(app, "Contents/Helpers/kiso-node");
mkdirSync(dirname(ownNode), { recursive: true });
cpSync(node, ownNode);
try {
	run("strip", ["-x", ownNode]); // its symbols, 17 MB; its signature is made again below
} catch {
	step("strip is not here: Node goes in whole");
}
// the one program that will hold Accessibility and Screen Recording (ADR-0071)
step("building Kiso Computer Use");
const computer = buildHelper(dirname(ownNode), version);

// Signed here and not by the builder, which signs nothing in a pull request's build. Every piece of code from the inside out, each
// with the hardened runtime; no identity is "-", ad hoc, which needs no secret. Electron's frameworks have no team when signed ad hoc,
// so library validation can be on only with a signer that has one (ADR-0070, 3).
const identity = process.env["KISO_DESKTOP_SIGN_IDENTITY"] || "-";
const plistOf = (keys) => `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${keys.map((k) => `<key>com.apple.security.cs.${k}</key><true/>`).join("")}</dict></plist>`;
const rights = (name, keys) => (writeFileSync(join(staging, name), plistOf(keys)), join(staging, name));
// a named signer also stamps the time from Apple's server, which notarization requires; ad hoc has none to stamp
const sign = (path, extra = []) => run("codesign", ["--force", "--sign", identity, "--options", "runtime", ...(identity === "-" ? [] : ["--timestamp"]), ...extra, path]);
// Node first: what it says of its signer says whether there is a team. It links only the system's libraries, so its validation stays on
sign(ownNode, ["--identifier", "work.kiso.desktop.node", "--entitlements", rights("node.plist", ["allow-jit"])]);
const team = /TeamIdentifier=(.+)/.exec(described(ownNode))?.[1]?.trim() ?? "not set";
const appRights = rights("app.plist", team === "not set" ? ["allow-jit", "disable-library-validation"] : ["allow-jit"]);
const isMachO = (file) => {
	const fd = openSync(file, "r");
	const magic = Buffer.alloc(4);
	readSync(fd, magic, 0, 4, 0);
	closeSync(fd);
	return ["cffaedfe", "cafebabe", "feedfacf", "bebafeca"].includes(magic.toString("hex"));
};
const code = readdirSync(realpathSync(app), { recursive: true, withFileTypes: true }).map((d) => join(d.parentPath, d.name)).filter((path) => path !== realpathSync(ownNode) && !path.startsWith(realpathSync(computer)) && realpathSync(path) === path && (lstatSync(path).isDirectory() ? /\.(app|framework)$/.test(path) : isMachO(path)));
const depth = (path) => path.split("/").length;
for (const path of code.sort((a, b) => depth(b) - depth(a) || Number(lstatSync(a).isDirectory()) - Number(lstatSync(b).isDirectory()))) sign(path, path.endsWith(".app") ? ["--entitlements", appRights] : []);
// Kiso Computer Use next: what it pins of Kiso.app (every file but itself and the app's own seal) is final now, and goes in under its seal
const pinsOf = () => run(join(computer, "Contents/MacOS/Kiso Computer Use"), ["--pins", app]);
const pins = JSON.parse(pinsOf());
if (Object.keys(pins).length < 100) throw new Error(`Kiso Computer Use pinned ${Object.keys(pins).length} files of Kiso.app`);
signHelper(computer, sign, pins);
sign(app, ["--entitlements", appRights]); // last: its seal holds every piece above
if (JSON.stringify(JSON.parse(pinsOf())) !== JSON.stringify(pins)) throw new Error("signing Kiso.app changed what Kiso Computer Use pins of it");
run("codesign", ["--verify", "--deep", "--strict", app]);
rmSync(staging, { recursive: true, force: true });
step(`signed by ${identity === "-" ? "no one (ad hoc)" : identity}, team ${team}; ${spawnSync("codesign", ["-d", "-r-", app], { encoding: "utf8" }).stdout.trim()}`);
step(`${app}: ${run("du", ["-sm", app]).split("\t")[0]} MB`);
