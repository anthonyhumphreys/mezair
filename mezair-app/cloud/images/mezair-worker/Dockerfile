# mezair-worker — generic cloud environment image (Vercel VCR / generic OCI /
# AWS microVM rootfs base). Runs the headless Mezair daemon as an ephemeral
# Mesh worker; see README.md for the bootstrap contract.
#
# Build:  ./prepare.sh && docker build -f Dockerfile -t mezair-worker .
FROM node:22-bookworm-slim

WORKDIR /opt/mezair

# better-sqlite3/node-pty ship prebuilds; the toolchain is belt-and-braces for
# platforms without one, plus git for code-task checkouts.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

ARG CODEX_CLI_VERSION=0.177.1
COPY install-codex-cli.sh ./install-codex-cli.sh
RUN CODEX_CLI_VERSION="$CODEX_CLI_VERSION" sh ./install-codex-cli.sh

COPY package.json ./
RUN npm install --omit=dev --include=optional --no-audit --no-fund \
  && node --input-type=module -e 'import {Agent} from "@cursor/sdk"; import {createRequire} from "node:module"; const require=createRequire(import.meta.url); require.resolve("@cursor/sdk-linux-"+process.arch+"/package.json"); if (!Agent.create) process.exit(1)'

# Only build the interactive pilot into an image after vendor review.
ARG ENABLE_CLAUDE_TERMINAL=false
RUN if [ "$ENABLE_CLAUDE_TERMINAL" = true ]; then \
  npm install --no-save --include=optional --no-audit --no-fund @anthropic-ai/claude-code@2.1.353 \
  && ./node_modules/.bin/claude --version | grep -F 2.1.353; fi

COPY mezair-daemon.mjs boot.mjs snapshot-lifecycle.mjs ./
COPY mezair-worker-boot ./bin/mezair-worker-boot
RUN chmod +x /opt/mezair/bin/mezair-worker-boot

ENV MEZAIR_DATA_DIR=/var/lib/mezair
RUN mkdir -p /var/lib/mezair /run/mezair

# Provisioners may override argv with the bootstrap JSON; the ENTRYPOINT
# script accepts it as argv[2] in addition to the env/file channels.
ENTRYPOINT ["/opt/mezair/bin/mezair-worker-boot"]
