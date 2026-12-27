FROM node:22-alpine
WORKDIR /app
COPY gateway/package*.json ./
RUN npm ci --omit=dev
COPY gateway/src ./src
COPY gateway/public ./public
ENV HOST=0.0.0.0
ENV PORT=4020
EXPOSE 4020
CMD ["node", "src/server.mjs"]
