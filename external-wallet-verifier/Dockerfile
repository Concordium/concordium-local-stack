# SPDX-License-Identifier: AGPL-3.0-only
FROM node:22-alpine

WORKDIR /app
COPY src ./src
COPY test ./test
COPY README.md ./README.md

ENV PORT=7022
EXPOSE 7022

USER node
CMD ["node", "src/server.mjs"]
