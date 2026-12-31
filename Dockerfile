# Fuse Feud game server, for hosts that run a container.
# The server has no dependencies, so this only copies the files it serves and runs.
FROM node:22-alpine
WORKDIR /app
COPY package.json server.js index.html manifest.webmanifest sw.js icon.svg icon-192.png icon-512.png apple-touch-icon.png ./
ENV PORT=3000
EXPOSE 3000
USER node
CMD ["node", "server.js"]
