import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

/** The renderer: bundled into out/renderer, which the host serves; the icon and the web manifest are copied beside it (an installed page's name and icon). */
export default defineConfig({
	root: "src/renderer",
	publicDir: "../../resources",
	plugins: [react()],
	// the release this page is built for: an upgrade under a running host serves a newer page than the host (finding #53)
	define: { __KISO_WEB_VERSION__: JSON.stringify((JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string }).version) },
	build: { outDir: "../../out/renderer", emptyOutDir: true, target: ["chrome120", "safari17"], sourcemap: false },
});
