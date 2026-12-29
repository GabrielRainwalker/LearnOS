# Learning_OS development sandbox.
# The container is the security boundary; inside it OpenCode runs in auto (YOLO) mode.
#
# OpenCode V2 is a different distribution from V1: `npm i -g opencode-ai` still installs 1.x.
# We use the official V2 installer, which resolves the current package (@opencode/cli-<os-arch>)
# and installs the native binary into ~/.opencode/bin. opencode.json in this repo is V2 format.
FROM node:22-bookworm

ARG OPENCODE_VERSION=
ARG PI_VERSION=latest

RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates jq ripgrep gh poppler-utils \
 && rm -rf /var/lib/apt/lists/*

# Pi (to smoke-test the extension inside the sandbox; S-01/S-09).
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@${PI_VERSION}

# Playwright Chromium for the browser smoke test (S-274); readable by the agent user.
ARG PLAYWRIGHT_VERSION=1.66.1
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium \
 && chmod -R a+rX /ms-playwright

# Non-root user; home dirs are volume-mounted by compose and the scheduler so auth/config/cache persist.
# Every mount point MUST exist here, owned by agent: Docker initialises a NEW named volume from the
# image's directory (content and owner). A mount point missing from the image yields a root-owned
# volume — that is how learnos-npm (/home/agent/.npm) broke `npm ci` in the gate (2026-11-13).
# Keep this list in sync with docker/compose.yml and AGENT_VOLUMES in scripts/scheduler.ts.
RUN useradd -m -s /bin/bash agent \
 && mkdir -p /home/agent/.config/opencode /home/agent/.local/share/opencode /home/agent/.local/state/opencode /home/agent/.cache/opencode /home/agent/.pi /home/agent/.npm \
 && chown -R agent:agent /home/agent
USER agent
ENV PATH=/home/agent/.opencode/bin:$PATH
# bash -l (entrypoint) resets PATH via /etc/profile; re-add it for login shells.
RUN echo 'export PATH="$HOME/.opencode/bin:$PATH"' >> /home/agent/.profile

# OpenCode V2 (pin with --build-arg OPENCODE_VERSION=2.x.y when you want reproducible builds).
RUN if [ -n "${OPENCODE_VERSION}" ]; then VERSION="${OPENCODE_VERSION}"; fi; \
    curl -fsSL https://opencode.ai/v2/install | bash \
 && opencode --version

WORKDIR /work
COPY --chown=agent:agent docker/entrypoint.sh /home/agent/entrypoint.sh
RUN chmod +x /home/agent/entrypoint.sh

ENTRYPOINT ["/home/agent/entrypoint.sh"]
CMD ["opencode"]
