# Mezair Desktop updates

Desktop can download stable releases from a Cloudflare Worker backed by the private
`mezair-desktop-releases` R2 bucket. GitHub Releases remains the manual download
source. The Worker has no public upload endpoint.

## Client behaviour

Only production builds with an embedded HTTPS origin **and** Ed25519 public key can
update. Hover over the refresh icon beside the version in the status bar to see
**Check for updates**. Click the icon for a manual check. Desktop
checks after 15 seconds and then every four hours. A newer release downloads in
the background and installs on normal quit. On macOS, **Quit to install** appears
after Squirrel has verified the signed application. No update forces a restart.

- Apple Silicon macOS uses the signed, notarized release's `Mezair-<version>-arm64-mac.zip`.
- Windows x64 uses the NSIS installer `Mezair.Setup.<version>.exe`. The feed
  signature authenticates its digest. This does not add Authenticode signing.
- Linux x64 replaces the running AppImage at its original path on clean quit.
  It checks the staged copy against the signed digest before renaming it.
  Shortcuts keep working even if the original filename contains an older version.
- Windows portable, deb and pacman installations continue to use their original
  installation method. Development, staging and candidate previews skip the feed.

Existing installs without a pinned key need one manual upgrade. Both variables
may be absent. Incomplete or invalid settings fail the production build.

## Activate the first release

1. In the `mezair-production` GitHub environment, configure `CLOUDFLARE_ACCOUNT_ID`
   and `CLOUDFLARE_DEPLOY_API_TOKEN` for the Mezair account. The deploy token needs
   permission to deploy the Worker and create or bind its bucket. Run **Mezair
   Desktop Updates Cloudflare** from `main`. Keep the bucket private, disable
   its R2 development URL and confirm `GET /health` on the chosen Worker origin.
2. Set `CLOUDFLARE_R2_ACCESS_KEY_ID` and `CLOUDFLARE_R2_SECRET_ACCESS_KEY` from
   a read/write token scoped to this bucket. Keep these credentials separate
   from the Worker deployment token.
3. Generate a dedicated Ed25519 key pair outside the repository. Back up the
   private key securely. Set secret `MEZAIR_UPDATE_PRIVATE_KEY` to the base64
   PKCS#8 DER private key and variable `MEZAIR_UPDATE_PUBLIC_KEY` to the base64
   SPKI DER public key. Only the final release publication step needs the secret.
   For example, from a private directory with OpenSSL and an authenticated GitHub CLI, run

   ```sh
   umask 077
   openssl genpkey -algorithm ED25519 -out desktop-updates.pem
   openssl pkcs8 -topk8 -nocrypt -in desktop-updates.pem -outform DER | openssl base64 -A |
     gh secret set MEZAIR_UPDATE_PRIVATE_KEY --repo anthonyhumphreys/mezair --env mezair-production
   openssl pkey -in desktop-updates.pem -pubout -outform DER | openssl base64 -A |
     gh variable set MEZAIR_UPDATE_PUBLIC_KEY --repo anthonyhumphreys/mezair --env mezair-production
   ```

4. Set `MEZAIR_UPDATE_ORIGIN` in the same environment to the bare HTTPS origin
   of the deployed Worker, without a path, query or credentials. Use a stable
   Mezair-controlled hostname. Verify the origin and matching keys before
   tagging the [next Desktop release](../AGENTS.md#desktop-versioning-and-releases).
   A successful Worker deployment alone supplies no installers or feeds.

## Publish and recover

With updates enabled, each build checks that its commit is on `main` and saves
its release files as workflow artifacts. The [publish job](../../.github/workflows/app-publish-desktop-update.yml)
checks the tag and commit again and downloads only those artifact IDs. It compares
the SHA-256 digest of each existing GitHub asset with the original file, uploads
only missing assets and checks the result. A changed or incomplete upload stops
the job before it can sign a feed. Each platform then runs
[`publish-desktop-update.mjs`](../../.github/scripts/publish-desktop-update.mjs).
The script checks the tag against the package version, verifies the signing key,
and creates an immutable asset. It streams the download back through the public
Worker and checks the size and SHA-512 digest before promoting the signed feed
with an R2 conditional write. A concurrent release cannot silently overwrite it.
A failed promotion may leave a GitHub release and an unreferenced R2 asset.
Check each platform's job before announcing an update.

If publication fails, confirm that the production origin and signing public key
still match the values embedded in the original build. Keep both unchanged for
the retry. Use **Re-run failed jobs** on the original platform run
(`gh run rerun <run-id> --failed`). This reuses the successful build, including
timestamps, checksums and metadata. A full rerun rebuilds the installers.
Use a higher version if the original artifacts have expired, any bytes have
changed or a bad release needs correction.
For a suspected key compromise, stop publication and withdraw the affected feeds.
A replacement trust key or hostname needs a new bootstrap build and a plan for
the existing pinned clients. Never overwrite an existing version or reuse an
old account's origin.

## Public routes and local checks

`<target>` is exactly `macos/arm64`, `windows/x64` or `linux/x64`. The path after
`/v1/` is the R2 key. Only these routes allow GET and HEAD access to objects.

- `/v1/<target>/feed.json` caches for 60 seconds on clients and five minutes at
  shared caches. Each IP can make 120 requests per minute.
- `/v1/<target>/releases/<version>/<asset>` accepts only the filename for that
  platform and stable version. Downloads support ranges and conditional reads,
  cache for one year and allow 30 requests per minute per IP.

Run the following checks from `mezair-app/` without any cloud credentials.

```sh
pnpm --dir updates-worker run types:check
pnpm --dir updates-worker run typecheck
pnpm --dir updates-worker run test
pnpm --dir updates-worker run dry-run
node --experimental-strip-types --test ../.github/scripts/publish-desktop-update.test.mjs
```
