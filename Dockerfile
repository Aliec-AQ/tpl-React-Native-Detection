# A Linux shell with what the CLI needs. The project folder is mounted, not copied (compose.yaml): see README.md, "Quick start".
# hermes-decomp needs glibc 2.39 or newer, so Debian 13 (trixie) or later: bookworm and alpine don't work.
FROM node:24-trixie-slim
# the heap is for index and tune
ENV HERMES_DECOMP_NO_UPDATE_CHECK=1 NODE_OPTIONS=--max-old-space-size=12288
# the tpl-rn command, like `npm link` (which would be lost with the container); it runs the mounted cli.mjs
RUN printf '#!/bin/sh\nexec node /app/cli.mjs "$@"\n' > /usr/local/bin/tpl-rn && chmod +x /usr/local/bin/tpl-rn
WORKDIR /app
CMD ["bash"]
