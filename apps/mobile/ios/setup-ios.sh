#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# iOS Setup Script - run on macOS only.
#
# The Xcode project (FoodWasteApp.xcodeproj/project.pbxproj) is committed: it is
# the official React Native 0.87.1 template project plus this app's bundle id,
# entitlements and GoogleService-Info.plist resource. This script no longer
# regenerates it - an earlier version did, from the 0.81 template, and would
# have overwritten all of that.
#
# Full walkthrough: docs/runbooks/ios-first-build.md
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MOBILE_DIR="$(dirname "$SCRIPT_DIR")"
MONOREPO_ROOT="$(dirname "$(dirname "$MOBILE_DIR")")"
IOS_DIR="$SCRIPT_DIR"
APP_DIR="$IOS_DIR/FoodWasteApp"
GOOGLE_PLIST="$APP_DIR/GoogleService-Info.plist"
INFO_PLIST="$APP_DIR/Info.plist"
PLACEHOLDER="com.googleusercontent.apps.YOUR_REVERSED_CLIENT_ID"
BUNDLE_ID="com.toofreshtowaste.app"

echo "──────────────────────────────────────────────────"
echo "  Too Fresh To Waste - iOS Setup"
echo "──────────────────────────────────────────────────"

# ── Pre-flight checks ────────────────────────────────────────────────────────
if [[ "$(uname)" != "Darwin" ]]; then
  echo "ERROR: This script must be run on macOS."
  exit 1
fi

if ! command -v xcodebuild &>/dev/null; then
  echo "ERROR: Xcode is not installed. Install it from the App Store."
  exit 1
fi

if ! command -v pod &>/dev/null; then
  echo "ERROR: CocoaPods is not installed. Install it with: brew install cocoapods"
  exit 1
fi

if ! command -v node &>/dev/null; then
  echo "ERROR: Node.js is not installed (the repo needs Node 24.x)."
  exit 1
fi

if [[ ! -s "$IOS_DIR/FoodWasteApp.xcodeproj/project.pbxproj" ]]; then
  echo "ERROR: FoodWasteApp.xcodeproj/project.pbxproj is missing or empty."
  echo "       It is committed; restore it with git, do not regenerate it."
  exit 1
fi

# ── Step 1: Firebase config (FirebaseApp.configure() crashes without it) ─────
echo ""
echo "Step 1: GoogleService-Info.plist..."
if [[ ! -f "$GOOGLE_PLIST" ]]; then
  echo "ERROR: $GOOGLE_PLIST not found."
  echo "       Firebase console -> Project settings -> Add app -> iOS,"
  echo "       bundle id $BUNDLE_ID, download GoogleService-Info.plist and put it"
  echo "       in ios/FoodWasteApp/. It is gitignored; never commit it."
  exit 1
fi

PLIST_BUNDLE_ID=$(/usr/libexec/PlistBuddy -c "Print :BUNDLE_ID" "$GOOGLE_PLIST" 2>/dev/null || true)
if [[ "$PLIST_BUNDLE_ID" != "$BUNDLE_ID" ]]; then
  echo "ERROR: GoogleService-Info.plist is for '$PLIST_BUNDLE_ID', the app is '$BUNDLE_ID'."
  echo "       Download the plist of the iOS app registered with $BUNDLE_ID."
  exit 1
fi
echo "✓ GoogleService-Info.plist found for $BUNDLE_ID"

# ── Step 2: Google Sign-In return scheme in Info.plist ───────────────────────
echo ""
echo "Step 2: Google Sign-In URL scheme..."
REVERSED_CLIENT_ID=$(/usr/libexec/PlistBuddy -c "Print :REVERSED_CLIENT_ID" "$GOOGLE_PLIST" 2>/dev/null || true)
if [[ -z "$REVERSED_CLIENT_ID" ]]; then
  echo "ERROR: GoogleService-Info.plist has no REVERSED_CLIENT_ID."
  echo "       Enable Google as a sign-in provider in Firebase Authentication,"
  echo "       then download the plist again."
  exit 1
fi
if grep -q "$PLACEHOLDER" "$INFO_PLIST"; then
  sed -i '' "s|$PLACEHOLDER|$REVERSED_CLIENT_ID|" "$INFO_PLIST"
  echo "✓ Info.plist now uses $REVERSED_CLIENT_ID (commit this change)"
elif grep -q "<string>$REVERSED_CLIENT_ID</string>" "$INFO_PLIST"; then
  echo "✓ Info.plist already uses $REVERSED_CLIENT_ID"
else
  echo "ERROR: Info.plist has a different Google URL scheme than this plist's"
  echo "       REVERSED_CLIENT_ID ($REVERSED_CLIENT_ID). Check which one is right."
  exit 1
fi

# ── Step 3: .xcode.env.local (node path for Xcode build phases) ──────────────
echo ""
echo "Step 3: .xcode.env.local..."
if [[ ! -f "$IOS_DIR/.xcode.env.local" ]]; then
  echo "export NODE_BINARY=$(command -v node)" > "$IOS_DIR/.xcode.env.local"
  echo "✓ Created .xcode.env.local"
else
  echo "✓ .xcode.env.local already exists"
fi

# ── Step 4: Install pods ─────────────────────────────────────────────────────
echo ""
echo "Step 4: CocoaPods..."
if [[ ! -d "$MONOREPO_ROOT/node_modules/react-native" ]]; then
  (cd "$MONOREPO_ROOT" && pnpm install --frozen-lockfile)
fi
(cd "$IOS_DIR" && pod install --repo-update)

if [[ ! -f "$IOS_DIR/FoodWasteApp.xcworkspace/contents.xcworkspacedata" ]]; then
  echo "ERROR: FoodWasteApp.xcworkspace was not generated. Check the pod install output."
  exit 1
fi
echo "✓ Pods installed, FoodWasteApp.xcworkspace created"

echo ""
echo "──────────────────────────────────────────────────"
echo "  ✓ iOS setup complete"
echo "──────────────────────────────────────────────────"
echo "Next:"
echo "  1. open $IOS_DIR/FoodWasteApp.xcworkspace"
echo "  2. FoodWasteApp target -> Signing & Capabilities -> choose your Team"
echo "     (bundle id, Associated Domains and Push are already configured)"
echo "  3. cd $MOBILE_DIR && pnpm dev:ios"
