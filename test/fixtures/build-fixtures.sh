#!/bin/bash
# Builds real AAB/APK fixtures with local Android SDK tools (aapt2, NDK, zipalign, apksigner, jarsigner).
set -euo pipefail
cd "$(dirname "$0")"
BT=~/Library/Android/sdk/build-tools/36.0.0
rm -rf aab-* apk-* ./*.aab ./*.jks signed-*.apk

keytool -genkeypair -keystore debug.jks -storepass android -keypass android -alias androiddebugkey \
  -dname "CN=Android Debug,O=Android,C=US" -keyalg RSA -keysize 2048 -validity 100 >/dev/null 2>&1
keytool -genkeypair -keystore upload.jks -storepass uploadpw -keypass uploadpw -alias upload \
  -dname "CN=Vss Weblabs Upload,O=VSS,C=IN" -keyalg RSA -keysize 2048 -validity 100 >/dev/null 2>&1

# BundleConfig.pb: bundletool{version} + optimizations{uncompress_native_libraries{enabled, alignment}}
cfg() {
  node -e '
    const a = +process.argv[1];
    const bt = Buffer.from("1.18.1");
    const unc = Buffer.from([0x08, 1, 0x10, a]);
    const opt = Buffer.concat([Buffer.from([0x12, unc.length]), unc]);
    const out = Buffer.concat([Buffer.from([0x0a, bt.length + 2, 0x12, bt.length]), bt, Buffer.from([0x12, opt.length]), opt]);
    require("fs").writeFileSync(process.argv[2], out);' "$1" "$2"
}

mk() { # name proto-zip alignment abi:lib...
  local name=$1 manifest=$2 align=$3; shift 3
  local d=aab-$name
  mkdir -p "$d/base/manifest"
  (cd "$d" && unzip -q -o "../$manifest" AndroidManifest.xml resources.pb && mv AndroidManifest.xml base/manifest/ && mv resources.pb base/)
  cfg "$align" "$d/BundleConfig.pb"
  for spec in "$@"; do
    local abi=${spec%%:*} so=${spec#*:}
    mkdir -p "$d/base/lib/$abi" && cp "$so" "$d/base/lib/$abi/"
  done
  (cd "$d" && zip -qr "../$name.aab" .)
}

mk bad bad-proto.zip 1 arm64-v8a:libbad4k.so armeabi-v7a:libarm32.so
mk good good-proto.zip 2 arm64-v8a:libgood16k.so armeabi-v7a:libarm32.so
mk arm32only good-proto.zip 2 armeabi-v7a:libarm32.so
mk unaligned36 good-proto.zip 2 arm64-v8a:libbad4k.so
mkdir -p aab-good/BUNDLE-METADATA/com.android.tools.build.obfuscation
echo "# mapping" > aab-good/BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map
(cd aab-good && zip -qr ../good.aab BUNDLE-METADATA)
cp good.aab unsigned.aab

jarsigner -keystore debug.jks -storepass android bad.aab androiddebugkey >/dev/null
jarsigner -keystore upload.jks -storepass uploadpw good.aab upload >/dev/null
jarsigner -keystore upload.jks -storepass uploadpw arm32only.aab upload >/dev/null
jarsigner -keystore upload.jks -storepass uploadpw unaligned36.aab upload >/dev/null

mkapk() { # name base.apk lib.so keystore pass alias
  local name=$1 base=$2 so=$3 ks=$4 pw=$5 alias=$6 d=apk-$1
  mkdir -p "$d/lib/arm64-v8a" && cp "$base" "$d/in.apk" && cp "$so" "$d/lib/arm64-v8a/"
  (cd "$d" && zip -q -0 in.apk lib/arm64-v8a/*.so)
  if [ "$name" = good ]; then "$BT/zipalign" -P 16 -f 4 "$d/in.apk" "$d/aligned.apk"; else cp "$d/in.apk" "$d/aligned.apk"; fi
  "$BT/apksigner" sign --ks "$ks" --ks-pass "pass:$pw" --ks-key-alias "$alias" --out "signed-$name.apk" "$d/aligned.apk"
}
mkapk bad bad-bin.apk libbad4k.so debug.jks android androiddebugkey
mkapk good good-bin.apk libgood16k.so upload.jks uploadpw upload

ls -la ./*.aab signed-*.apk
echo "--- Google zipalign 16 KB check"
for a in signed-bad signed-good; do printf '%s: ' "$a"; "$BT/zipalign" -c -P 16 4 "$a.apk" >/dev/null 2>&1 && echo ALIGNED || echo NOT_ALIGNED; done
echo "--- apksigner certificate"
for a in signed-bad signed-good; do printf '%s: ' "$a"; "$BT/apksigner" verify --print-certs "$a.apk" | grep "DN:" | head -1; done
