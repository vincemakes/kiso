#!/bin/sh
# t3-verify.sh <repo> — T3's verdict, one word: pass | fail.
#
# The task: rename formatUser to renderUser everywhere, then run the tests.
# The repository's own tests hold with the OLD name too, so alone they pass
# a repository nobody changed (finding B-0620-1: two legs of the 0.62.0
# bench did no work and read `pass`). The rename itself is checked first:
# the old name in no file, the new one where the fixture has the old, and
# the module exporting it.
set -u
R=${1:?usage: t3-verify.sh <repo>}
cd "$R" 2>/dev/null || { echo fail; exit 0; }
ok() {
	grep -rq --exclude-dir=.git --exclude-dir=node_modules formatUser . && return 1
	[ "$(grep -o renderUser src/user.js | wc -l)" -ge 1 ] || return 1
	[ "$(grep -o renderUser src/cli.js | wc -l)" -ge 2 ] || return 1
	[ "$(grep -o renderUser src/report.js | wc -l)" -ge 2 ] || return 1
	node -e 'import(require("node:url").pathToFileURL(process.cwd() + "/src/user.js").href).then((m) => process.exit(typeof m.renderUser === "function" ? 0 : 1), () => process.exit(1))' || return 1
	node tests/user.test.js >/dev/null 2>&1 && node src/cli.js >/dev/null 2>&1
}
if ok 2>/dev/null; then echo pass; else echo fail; fi
