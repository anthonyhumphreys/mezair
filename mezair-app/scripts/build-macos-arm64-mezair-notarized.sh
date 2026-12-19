#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

usage() {
  cat <<'EOF'
Build, sign, and notarize Mezair for macOS Apple Silicon.

Usage:
  pnpm run dist:mac:arm64:mezair:notarized
  pnpm run dist:mac:arm64:mezair:signed
  bash scripts/build-macos-arm64-mezair-notarized.sh

--sign-only builds into dist/signed using the Mezair Ltd Developer ID Application
identity in the local keychain. It skips notarization and never publishes.

Required host tools:
  macOS on Apple Silicon, Xcode command line tools, notarytool, stapler.

Signing environment:
  CSC_LINK + CSC_KEY_PASSWORD
    Developer ID Application certificate as a path, URL, or base64 .p12, plus its password.
  or CSC_NAME
    Name/hash of an installed Developer ID Application identity in the keychain.

Notarization environment, choose exactly one:
  APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER
    APPLE_API_KEY must be a path to the App Store Connect .p8 key.
  APPLE_API_KEY_BASE64 + APPLE_API_KEY_ID + APPLE_API_ISSUER
    Convenience form for CI secrets; this script writes the key to a temporary .p8 file.
  APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID
    Apple ID auth with an app-specific password.
  APPLE_KEYCHAIN_PROFILE
    Profile previously stored with `xcrun notarytool store-credentials`.
    APPLE_KEYCHAIN is optional.

Optional:
  SKIP_PNPM_INSTALL=1
    Skip pnpm install even when node_modules is missing.
  ALLOW_NON_ARM64_HOST=1
    Allow running from a non-arm64 macOS host while still producing arm64 artifacts.
  ALLOW_SIGNING_AUTO_DISCOVERY=1
    Allow electron-builder to discover a Developer ID Application identity implicitly.
  DEBUG=electron-builder,electron-notarize*
    More verbose signing/notarization output.
EOF
}

fail() {
  echo "[mezair-notarized] ERROR: $*" >&2
  exit 1
}

info() {
  echo "[mezair-notarized] $*"
}

env_present() {
  [[ -n "${!1:-}" ]]
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Missing required command: $1"
}

require_env_group() {
  local group_name="$1"
  shift

  local missing=()
  for name in "$@"; do
    if ! env_present "${name}"; then
      missing+=("${name}")
    fi
  done

  if [[ "${#missing[@]}" -gt 0 ]]; then
    fail "${group_name} is incomplete. Missing: ${missing[*]}"
  fi
}

count_completed_notary_methods() {
  local completed=0

  if env_present APPLE_API_KEY || env_present APPLE_API_KEY_BASE64 || env_present APPLE_API_KEY_ID || env_present APPLE_API_ISSUER; then
    require_env_group "App Store Connect API key notarization" APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
    completed=$((completed + 1))
  fi

  if env_present APPLE_ID || env_present APPLE_APP_SPECIFIC_PASSWORD || env_present APPLE_TEAM_ID; then
    require_env_group "Apple ID notarization" APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID
    completed=$((completed + 1))
  fi

  if env_present APPLE_KEYCHAIN_PROFILE; then
    completed=$((completed + 1))
  fi

  echo "${completed}"
}

prepare_api_key_from_base64() {
  if env_present APPLE_API_KEY || ! env_present APPLE_API_KEY_BASE64; then
    return
  fi

  notary_key_dir="$(mktemp -d "${TMPDIR:-/tmp}/mezair-notary-key.XXXXXX")"
  export APPLE_API_KEY="$notary_key_dir/AuthKey.p8"
  (umask 077; printf '%s' "$APPLE_API_KEY_BASE64" | base64 --decode >"$APPLE_API_KEY")
  unset APPLE_API_KEY_BASE64
}

notary_key_dir=""
cleanup() {
  if [[ -n "$notary_key_dir" ]]; then
    rm -f "$notary_key_dir/AuthKey.p8"
    rmdir "$notary_key_dir"
  fi
}
trap cleanup EXIT

if [[ "${1:-}" == "--" ]]; then
  shift
fi

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

team_id="8JKS2SZ3MY"
output_dir="dist"
notarize=true
if [[ "${1:-}" == "--sign-only" ]]; then
  output_dir="dist/signed"
  notarize=false
  # Select only a local Developer ID identity, even on a multi-team build host.
  unset CSC_LINK CSC_KEY_PASSWORD
  export CSC_NAME="(${team_id})"
fi

[[ "$(uname -s)" == "Darwin" ]] || fail "macOS signing and notarization must run on macOS."
if [[ "$(uname -m)" != "arm64" && "${ALLOW_NON_ARM64_HOST:-0}" != "1" ]]; then
  fail "This script targets Apple Silicon and expects an arm64 host. Set ALLOW_NON_ARM64_HOST=1 to override."
fi

require_command node
require_command pnpm
require_command codesign
require_command hdiutil
require_command unzip
require_command xcrun

if env_present CSC_LINK; then
  require_env_group "Developer ID certificate signing" CSC_LINK CSC_KEY_PASSWORD
  export CSC_NAME="($team_id)"
else
  if ! env_present CSC_NAME && [[ "${ALLOW_SIGNING_AUTO_DISCOVERY:-0}" != "1" ]]; then
    fail "Set CSC_LINK + CSC_KEY_PASSWORD, CSC_NAME or ALLOW_SIGNING_AUTO_DISCOVERY=1."
  fi
  require_command security
  signing_identities="$(security find-identity -v -p codesigning 2>/dev/null)" || fail "Could not inspect code-signing identities in the keychain."
  # Pin the actual certificate hash so a partial name cannot select another team.
  identity_hash="$(awk -v team="($team_id)" -v name="${CSC_NAME:-}" '
    /"Developer ID Application: / && index($0, team) && (name == "" || index($0, name)) { print $2; exit }
  ' <<<"$signing_identities")"
  [[ -n "$identity_hash" ]] || fail "No matching Developer ID Application certificate for Mezair Ltd ($team_id) in the keychain."
  export CSC_NAME="$identity_hash"
fi

if [[ "${CSC_IDENTITY_AUTO_DISCOVERY:-}" == "false" ]]; then
  fail "CSC_IDENTITY_AUTO_DISCOVERY=false disables signing. Unset it or set it to true."
fi
export CSC_IDENTITY_AUTO_DISCOVERY="${CSC_IDENTITY_AUTO_DISCOVERY:-true}"

if [[ "$notarize" == true ]]; then
  require_command spctl
  xcrun --find notarytool >/dev/null || fail "Xcode notarytool is not available. Install/select Xcode 13 or newer."
  xcrun --find stapler >/dev/null || fail "Xcode stapler is not available. Install/select Xcode command line tools."
  prepare_api_key_from_base64
  if env_present APPLE_API_KEY && [[ ! -s "${APPLE_API_KEY}" ]]; then
    fail "APPLE_API_KEY must point to a nonempty .p8 file."
  fi
  if env_present APPLE_TEAM_ID && [[ "$APPLE_TEAM_ID" != "$team_id" ]]; then
    fail "APPLE_TEAM_ID must match Mezair Ltd ($team_id)."
  fi
  notary_method_count="$(count_completed_notary_methods)"
  if [[ "${notary_method_count}" -ne 1 ]]; then
    fail "Configure exactly one notarization credential strategy. Run with --help for details."
  fi
fi

export MEZAIR_BUILD_BRAND="mezair"
export MEZAIR_BRAND="mezair"

if [[ ! -d node_modules && "${SKIP_PNPM_INSTALL:-0}" != "1" ]]; then
  info "node_modules is missing; running pnpm install --frozen-lockfile"
  pnpm install --frozen-lockfile
fi

info "building signed Mezair macOS arm64 artifacts (notarize=$notarize)"
node scripts/dist.mjs \
  --mac dmg zip \
  --arm64 \
  --publish never \
  --brand=mezair \
  -c.directories.output="$output_dir" \
  -c.forceCodeSigning=true \
  -c.mac.forceCodeSigning=true \
  -c.mac.type=distribution \
  -c.mac.notarize="$notarize"

app_path="$output_dir/mac-arm64/Mezair.app"
[[ -d "${app_path}" ]] || fail "Expected app was not found at ${app_path}."

info "validating Developer ID signature"
signature_info="$(codesign -dv --verbose=4 "${app_path}" 2>&1)" || fail "Could not inspect the app signature."
if ! grep -q 'Authority=Developer ID Application:' <<<"${signature_info}"; then
  fail "The app is not signed with a Developer ID Application certificate."
fi
grep -Fxq "TeamIdentifier=$team_id" <<<"$signature_info" || fail "Unexpected Apple signing team."
grep -Fxq 'Identifier=dev.mezair.app.desktop' <<<"$signature_info" || fail "Unexpected desktop bundle ID."
codesign --verify --deep --strict --verbose=2 "${app_path}"

if [[ "$notarize" == true ]]; then
  info "validating Gatekeeper assessment"
  spctl --assess --type execute --verbose=2 "${app_path}"
  info "validating notarization ticket"
  xcrun stapler validate "${app_path}"
fi

shopt -s nullglob
dmg_artifacts=("$output_dir"/Mezair-[0-9]*-arm64.dmg)
zip_artifacts=("$output_dir"/Mezair-[0-9]*-arm64-mac.zip)
[[ "${#dmg_artifacts[@]}" -eq 1 ]] || fail "Expected one versioned arm64 DMG, found ${#dmg_artifacts[@]}."
[[ "${#zip_artifacts[@]}" -eq 1 ]] || fail "Expected one versioned arm64 ZIP, found ${#zip_artifacts[@]}."

info "verifying installer archives"
hdiutil verify "${dmg_artifacts[0]}"
unzip -t "${zip_artifacts[0]}"

info "verified artifacts"
printf '%s\n' "${dmg_artifacts[0]}" "${zip_artifacts[0]}"
