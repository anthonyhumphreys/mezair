# Vercel Sandbox on a customer project

Deploy this directory as a separate Node project in the customer's Vercel team.
The customer pays for the sandbox. The function uses the project's
[deployment OIDC identity](https://vercel.com/docs/sandbox/concepts/authentication)
through `@vercel/sandbox`. Keep that identity inside the function. Never put
Vercel account tokens, refreshed OIDC tokens or a Vercel API proxy on the
Mezair connection form.

## Set up

1. Run `pnpm install --ignore-workspace --frozen-lockfile` and `pnpm test`
   here. The project is independent of Desktop.
2. Build the [worker image](../images/mezair-worker/README.md) and push it to
   a private Vercel Container Registry repository accessible to this project.
   Record the [image digest](https://vercel.com/docs/sandbox/concepts/images).
3. Enable OIDC and Sandbox for this project. Use a dedicated project for a
   single operator. Anyone with its provisioner key can incur compute charges
   and stop workers in this deployment. Apply customer-side spend, concurrency
   and request limits. Only expose the function to the intended operator.
4. Set these values in the project's protected deployment environment.

   - `MEZAIR_WORKER_IMAGE` uses the form
     `vcr.vercel.com/team/project/worker@sha256:<64 lowercase hex digits>`.
   - `MEZAIR_BACKEND_URL` is the exact HTTPS Mesh backend base URL, including
     any path prefix. The bootstrap must match it.
   - `MEZAIR_WORKER_HOSTS` contains comma-separated exact hostnames for this
     backend and the chosen provider. The pinned checkout arrives over the
     backend connection. Wildcards are refused.
   - `MEZAIR_PROVISIONER_KEY` is a new secret for this deployment. Generate it
     locally in a trusted shell and save it in a password manager.
   - `MEZAIR_WORKER_CREATES` must be exactly `true` to create a sandbox.
     Keep it off until the project has authorization, limits and a reviewed image.

   ```sh
   node -e "console.log('mezair-vp1-' + require('node:crypto').randomBytes(32).toString('hex'))"
   ```

5. In Desktop, add a **Vercel Sandbox** connection. Enter this project's
   HTTPS origin without a path, and only its generated provisioner key.
   Keep request and response bodies and authorization headers out of logs.
   Never use a deployment protection bypass token as the provisioner key.

## Operations

The desktop sends an authenticated request to `POST /v1/environments` with a
single-use ephemeral enrollment code and a lifetime between 60 and 3600 seconds.
The image and the network policy are fixed by the deployment. The function
starts a nonpersistent named sandbox and launches the boot command with a
command-local environment variable. Its response contains the opaque sandbox
name. A failed boot triggers a stop attempt.

Use `GET /v1/environments/<name>` for status and
`DELETE /v1/environments/<name>` to stop. A stop request can return pending.
The desktop checks again for a confirmed termination receipt. Disable creates
first during an incident. Keep the project, credentials and status routes
available until cleanup completes. Check the Vercel dashboard for any worker
whose create response was lost. Rotate the separate provisioner key in both
places after revoking a connection.

Exercise create, inspection, denial of an unlisted host, expiry, explicit stop
and a lost response in an isolated customer project before rollout. Local
tests inject a sandbox double and cannot establish vendor permission or live
deployment readiness. Review the [Vercel API terms](https://vercel.com/legal/api-terms)
and customer agreement for the intended use.
