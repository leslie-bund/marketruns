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
python3 - "$APK" "$EXPO_PUBLIC_EDGE_URL" <<'PY'
import sys
from zipfile import ZipFile

apk, required_url = sys.argv[1], sys.argv[2].encode()
with ZipFile(apk) as archive:
    bundle = archive.read("assets/index.android.bundle")
if b"http://localhost:8787" in bundle:
    raise SystemExit("Refusing APK: development localhost is embedded")
if required_url not in bundle:
    raise SystemExit("Refusing APK: required staging Edge URL is missing")
print("Verified staging Edge URL and no localhost in APK bundle")
PY

VERSION=$(git -C "$REPO_DIR" rev-parse --short HEAD)
mkdir -p "$REPO_DIR/dist"
cp "$APK" "$REPO_DIR/dist/Market-Runs-staging.apk"
cp "$APK" "$REPO_DIR/dist/Market-Runs-staging-$VERSION.apk"
shasum -a 256 "$REPO_DIR/dist/Market-Runs-staging-$VERSION.apk"
