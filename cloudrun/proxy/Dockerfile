# DriveAI Cloud Run Proxy & MCP Server — Node 24 Alpine non-root, zero runtime npm deps.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json server.mjs relais.mjs mcp.mjs mirror-sync.mjs engines.bundle.mjs ./
COPY mcp-core ./mcp-core
USER node
CMD ["node", "server.mjs"]
