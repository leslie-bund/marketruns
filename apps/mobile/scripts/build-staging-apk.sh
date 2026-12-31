#!/usr/bin/env bash
set -euo pipefail

MOBILE_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
REPO_DIR=$(cd -- "$MOBILE_DIR/../.." && pwd)
ENV_FILE="${1:-$REPO_DIR/infra/.staging/.dev.vars}"

set -a
source "$ENV_FILE"
set +a

export EAS_BUILD_PROFILE=staging
export CI=1
export JAVA_HOME="${JAVA_HOME:-$(/usr/libexec/java_home -v 21)}"
export PATH="$JAVA_HOME/bin:$PATH"

: "${EXPO_PUBLIC_EDGE_URL:?EXPO_PUBLIC_EDGE_URL is required}"
: "${EXPO_PUBLIC_FLW_PUBLIC_KEY:?EXPO_PUBLIC_FLW_PUBLIC_KEY is required}"
: "${GOOGLE_MAPS_API_KEY:?GOOGLE_MAPS_API_KEY is required}"

cd "$MOBILE_DIR"
pnpm exec expo prebuild --no-install

cd android
./gradlew -Dorg.gradle.jvmargs="-Xmx4096m -XX:MaxMetaspaceSize=512m" :app:assembleRelease

APK=app/build/outputs/apk/release/app-release.apk
BUNDLE_TEXT=$(unzip -p "$APK" assets/index.android.bundle | strings)

if [[ "$BUNDLE_TEXT" == *"http://localhost:8787"* ]]; then
  echo "Refusing APK: development localhost is embedded" >&2
  exit 1
fi
if [[ "$BUNDLE_TEXT" != *"$EXPO_PUBLIC_EDGE_URL"* ]]; then
  echo "Refusing APK: required staging Edge URL is missing" >&2
  exit 1
fi
VERSION=$(git -C "$REPO_DIR" rev-parse --short HEAD)
mkdir -p "$REPO_DIR/dist"
cp "$APK" "$REPO_DIR/dist/Market-Runs-staging.apk"
cp "$APK" "$REPO_DIR/dist/Market-Runs-staging-$VERSION.apk"
shasum -a 256 "$REPO_DIR/dist/Market-Runs-staging-$VERSION.apk"
