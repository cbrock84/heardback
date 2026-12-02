# Heardback standalone app. No npm dependencies: Node's built-in SQLite and HTTP server.
FROM node:22-alpine
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data NODE_NO_WARNINGS=1
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY client ./client
COPY examples ./examples
COPY migrations ./migrations
COPY app ./app
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "app/node.js"]
