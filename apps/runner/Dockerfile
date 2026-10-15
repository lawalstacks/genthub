# Genthub managed runner image.
#
# The donor image ships the shim that @cloudflare/sandbox file operations talk
# to, but it has no shell. Keep its tag equal to the installed @cloudflare/sandbox
# version, and copy the shim into a real Linux base with the toolchain a coding
# agent needs (git, node, python, a shell).
ARG SANDBOX_TOOLS_IMAGE=docker.io/cloudflare/sandbox:1.0.1
FROM ${SANDBOX_TOOLS_IMAGE} AS sandbox-tools

FROM alpine:3.23
COPY --from=sandbox-tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim

# A working toolchain for real repo work: git over HTTPS, node, python, a shell.
RUN apk add --no-cache \
      git \
      nodejs \
      npm \
      python3 \
      bash \
      ca-certificates \
      openssh-client \
 && update-ca-certificates

# Each run gets an ephemeral checkout of the target repo under /workspace.
RUN mkdir -p /workspace
WORKDIR /workspace

# The agent loop the Durable Object runs. Reads /workspace/run.json, performs the
# full coordination + git loop, and writes a JSON result to stdout.
COPY harness.mjs /workspace/harness.mjs

# Keep the container alive so the Durable Object can exec into it.
CMD ["sleep", "infinity"]
