# ProElite mobile bundled-assets pilot

Experimental branch only. Do not merge or distribute until the release gates pass.
The pilot uses a different application ID so installation will not replace the existing Android client or its local data. It bundles the compiled React app rather than setting a remote server.url. Existing web/Windows releases and production database permissions are unchanged.

## Build
Use Node 22+, JDK 21 and Android SDK 36. At repository root:
```sh
npm install --no-package-lock
npm run build -- --base=/
node scripts/security-build.mjs build dist
cd mobile/capacitor
npm install
mkdir -p www
cp -R ../../dist/. www/
npx cap add android
npx cap sync android
cd android
./gradlew assembleDebug
```
Commit a reviewed package-lock.json before release. Direct dependencies are pinned; transitive dependency reproducibility is not yet established. The generated native platform is not yet a maintained source tree. For iOS run cap add ios and cap sync ios on a configured Mac/Xcode host; signing/provisioning is separate.

## Safety and compatibility gates
- Test using a separate pilot account and copied/synthetic project data. Never reset WebView/IndexedDB storage or overwrite the existing Drive backup to test migration.
- Native origins differ from GitHub Pages. Production edge function CORS, reset links, report URLs and Google OAuth require separate review; do not weaken production origin or authorization checks for the pilot.
- Implement native Google OAuth, secure token storage, camera/photo import preserving original bytes, filesystem export, native share and device key/license proof.
- Verify PDF/Word/Excel export, large JSON migration and round-trip sync before approving any release.
- App updates must be signed native releases; existing web version selector is not a native updater.
- No public APK artifact, no approval or upload to production installer paths from this pilot. Debug APK is only for development. Use a separate authorized private distribution path for actual device testing after security review.
