# Learning_OS development sandbox.
# The container is the security boundary; inside it OpenCode runs in auto (YOLO) mode.
FROM node:22-bookworm

ARG OPENCODE_VERSION=latest
ARG PI_VERSION=latest

RUN apt-get update \
 && apt-get install -y --no-install-recommends git curl ca-certificates jq ripgrep gh \
 && rm -rf /var/lib/apt/lists/*

# OpenCode (dev agents) + Pi (to smoke-test the extension inside the sandbox).
RUN npm install -g opencode-ai@${OPENCODE_VERSION} \
 && npm install -g --ignore-scripts @earendil-works/pi-coding-agent@${PI_VERSION}

# Non-root user; home dirs are volume-mounted by compose so auth/config persist.
RUN useradd -m -s /bin/bash agent \
 && mkdir -p /home/agent/.config/opencode /home/agent/.local/share/opencode /home/agent/.local/state/opencode /home/agent/.cache/opencode /home/agent/.pi \
 && chown -R agent:agent /home/agent
USER agent
WORKDIR /work

ENV OPENCODE_CONFIG=/work/opencode.json
ENTRYPOINT ["/bin/bash", "-lc"]
CMD ["opencode"]
