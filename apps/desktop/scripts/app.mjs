// `npm run app`: builds release/mac-arm64/Kiso.app, signed ad hoc, for Apple silicon. The kiso packages go in as npm users get them: packed
// from this tree and installed, with what they need, into a folder of their own. Nothing is published, and nothing here is read by the
// root build. The root must be built first (`npm ci && npm run build` at the top of the repository).
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("..", import.meta.url));
const root = join(here, "../..");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const own = json(join(here, "package.json"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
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

const electron = createRequire(import.meta.url).resolve("electron/package.json");
run(process.execPath, [join(electron, "../install.js")], here);
const release = join(here, "release");
rmSync(release, { recursive: true, force: true });
const { build, Platform, Arch } = createRequire(import.meta.url)("electron-builder");
await build({
	projectDir: staging,
	targets: Platform.MAC.createTarget("dir", Arch.arm64),
	publish: "never",
	config: {
		appId: "work.kiso.desktop",
		productName: "Kiso",
		// plain files: the host and the background tasks' runner are started from them by path
		asar: false,
		npmRebuild: false,
		electronVersion: json(electron).version,
		electronDist: join(electron, "../dist"),
		electronLanguages: ["en"],
		directories: { output: release },
		files: ["dist/**", "node_modules/**", "package.json", "!packs"],
		mac: { icon: join(here, "../web/resources/icon.png"), category: "public.app-category.developer-tools", identity: null, hardenedRuntime: false, gatekeeperAssess: false },
	},
});
const app = join(release, "mac-arm64/Kiso.app");
for (const name of Object.keys(own.dependencies)) if (!existsSync(join(app, "Contents/Resources/app/node_modules", name, name in fromNpm ? "package.json" : "dist/index.js"))) throw new Error(`${name} is not in the built app`);
// node-pty's tarball holds spawn-helper without its executable bit, and nothing of node-pty's sets it (ADR-0068, 3.1): set here, before
// the bundle is signed, and checked
const helper = join(app, "Contents/Resources/app/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper");
chmodSync(helper, 0o755);
if ((statSync(helper).mode & 0o111) !== 0o111) throw new Error(`${helper} is not executable`);
// signed here and not by the builder, which signs nothing in a pull request's build; "-" is no identity, so no secret is involved
run("codesign", ["--force", "--deep", "--sign", "-", app]);
run("codesign", ["--verify", "--deep", "--strict", app]);
rmSync(staging, { recursive: true, force: true });
step(`${app}: ${run("du", ["-sm", app]).split("\t")[0]} MB`);
