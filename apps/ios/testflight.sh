#!/bin/bash
# Archive Kiso for iPhone, export it, check what Apple would get, and only then upload it to TestFlight (internal testing only).
#
#   apps/ios/testflight.sh <empty folder outside the repository>            archive, export and check; uploads nothing
#   apps/ios/testflight.sh <the same folder> --upload                        checks that archive again, then uploads it
#
# Needs Xcode signed in to the team named in Config/Kiso.xcconfig (DEVELOPMENT_TEAM); signing is automatic, so the first run may
# make the distribution certificate and profiles (-allowProvisioningUpdates). Nothing here names an account, a key or a password.
# The build number is CURRENT_PROJECT_VERSION in the xcconfig: Apple refuses one it already has, so raise it in a PR first.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
out=${1:-}
upload=${2:-}
fail() { echo "testflight: $*" >&2; exit 1; }

[ -n "$out" ] || fail "usage: $0 <empty folder outside the repository> [--upload]"
[ -z "$upload" ] || [ "$upload" = "--upload" ] || fail "the second argument can only be --upload"
[ -z "$(git -C "$here" status --porcelain)" ] || fail "the working tree has changes; build only what is committed"
case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
case "$out/" in "$(git -C "$here" rev-parse --show-toplevel)/"*) fail "the folder must be outside the repository" ;; esac
mkdir -p "$out"
out=$(cd "$out" && pwd)
[ -z "$(ls -A "$out")" ] || [ -f "$out/commit" ] || fail "$out is not empty, and holds no archive made by this script"

value() { sed -n "s|^$1 = *||p" "$here/Config/Kiso.xcconfig" | sed 's|\$()||g'; }
team=$(value DEVELOPMENT_TEAM)
bundle=$(value KISO_BUNDLE_ID)
relay=$(value KISO_RELAY_URL)
[ -n "$team" ] || fail "DEVELOPMENT_TEAM is empty in Config/Kiso.xcconfig"
[ -n "$relay" ] || fail "KISO_RELAY_URL is empty in Config/Kiso.xcconfig: the build would pair without notices"

options() { # $1: export (to check) or upload
	cat >"$out/$1.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>$1</string>
	<key>testFlightInternalTestingOnly</key><true/>
	<key>teamID</key><string>$team</string>
	<key>signingStyle</key><string>automatic</string>
	<key>manageAppVersionAndBuildNumber</key><false/>
	<key>uploadSymbols</key><true/>
</dict></plist>
EOF
}

head=$(git -C "$here" rev-parse HEAD)
if [ -d "$out/Kiso.xcarchive" ]; then
	[ "$(cat "$out/commit" 2>/dev/null)" = "$head" ] || fail "$out holds an archive of another commit; use an empty folder"
else
	echo "$head" >"$out/commit"
	echo "testflight: archiving $(git -C "$here" rev-parse --short HEAD) for team $team"
	# signed: an unsigned archive loses the push and keychain entitlements on export
	xcodebuild archive -project "$here/Kiso.xcodeproj" -scheme Kiso -configuration Release -destination generic/platform=iOS \
		-archivePath "$out/Kiso.xcarchive" -derivedDataPath "$out/dd" -allowProvisioningUpdates >"$out/archive.log" 2>&1 ||
		fail "archive failed; see $out/archive.log"
	options export
	rm -rf "$out/check"
	xcodebuild -exportArchive -archivePath "$out/Kiso.xcarchive" -exportPath "$out/check" -exportOptionsPlist "$out/export.plist" \
		-allowProvisioningUpdates >"$out/export.log" 2>&1 || fail "export failed; see $out/export.log"
fi

# What Apple would get: the exported package, opened
rm -rf "$out/opened"
mkdir "$out/opened"
unzip -q "$out/check/Kiso.ipa" -d "$out/opened"
app="$out/opened/Payload/Kiso.app"
ext="$app/PlugIns/KisoNotices.appex"
rights() { codesign -d --entitlements - --xml "$1" 2>/dev/null | plutil -extract "$2" raw -o - - 2>/dev/null || true; }
info() { plutil -extract "$2" raw -o - "$1/Info.plist" 2>/dev/null || true; }
groups() { codesign -d --entitlements - --xml "$1" 2>/dev/null | plutil -extract keychain-access-groups json -o - - 2>/dev/null || true; }
expect() { [ "$2" = "$3" ] && echo "  ok  $1: $2" || fail "$1 is '$2', not '$3'"; }

echo "testflight: checking $out/check/Kiso.ipa"
expect "bundle id" "$(info "$app" CFBundleIdentifier)" "$bundle"
expect "extension bundle id" "$(info "$ext" CFBundleIdentifier)" "$bundle.notices"
expect "relay" "$(info "$app" KisoRelayURL)" "$relay"
expect "aps-environment" "$(rights "$app" aps-environment)" "production"
expect "beta-reports-active" "$(rights "$app" beta-reports-active)" "true"
expect "get-task-allow" "$(rights "$app" get-task-allow)" "false"
expect "extension get-task-allow" "$(rights "$ext" get-task-allow)" "false"
expect "keychain groups" "$(groups "$app")" "[\"$team.$bundle\",\"$team.$bundle.shared\"]"
expect "extension keychain groups" "$(groups "$ext")" "[\"$team.$bundle.shared\"]"
signer=$(codesign -dvv "$app" 2>&1 | sed -n 's|^Authority=||p' | head -1)
case "$signer" in "Apple Distribution: "*"($team)") echo "  ok  signed by Apple Distribution ($team)" ;; *) fail "signed by '$signer', not an Apple Distribution certificate of $team" ;; esac
! grep -q KisoDev "$app/Kiso" || fail "the binary holds the Simulator's debug arguments (KisoDev): not a Release build"
echo "  ok  version $(info "$app" CFBundleShortVersionString) ($(info "$app" CFBundleVersion))"

if [ "$upload" != "--upload" ]; then
	echo "testflight: checked; nothing uploaded. To upload this archive: $0 $out --upload"
	exit 0
fi
options upload
xcodebuild -exportArchive -archivePath "$out/Kiso.xcarchive" -exportPath "$out/uploaded" -exportOptionsPlist "$out/upload.plist" \
	-allowProvisioningUpdates >"$out/upload.log" 2>&1 || fail "upload failed; see $out/upload.log"
grep -q "Upload succeeded" "$out/upload.log" || fail "xcodebuild did not say the upload succeeded; see $out/upload.log"
echo "testflight: uploaded; App Store Connect shows it under TestFlight once Apple has processed it (5 to 30 minutes)"
