/**
 * The self-contained single-file bundle, dist/kiso-web.mjs: the secret
 * patterns of @vincemakes/kiso-secrets are inlined, node builtins stay
 * external. Another host imports the file and needs nothing else.
 */
import { build } from "esbuild";

await build({
	entryPoints: ["src/index.ts"],
	outfile: "dist/kiso-web.mjs",
	bundle: true,
	format: "esm",
	platform: "node",
	target: "node22",
	logLevel: "warning",
});
