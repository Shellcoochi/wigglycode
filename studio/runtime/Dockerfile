FROM node:24-bookworm-slim
WORKDIR /app
COPY server.mjs database.mjs access.mjs projection.mjs publication.mjs sync.mjs build.mjs application.json version.txt project-id.txt package.json ./
COPY --chown=node:node schema.sql ./
COPY public/index.html public/app.js public/app.css public/forms.json ./public/
COPY custom/validate.mjs custom/business.mts ./custom/
RUN mkdir /app/data && chown node:node /app/data
USER node
RUN node build.mjs
ENV HOST=0.0.0.0 PORT=3000 DATA_DIR=/app/data
EXPOSE 3000
CMD ["node", "server.mjs"]
