# Runs webStream on your own machine or server with wrangler's local runtime.
# The Cloudflare route in the README is still the free hosted option.
FROM node:22-slim
WORKDIR /app
ENV WRANGLER_SEND_METRICS=false
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
EXPOSE 8787
# The database lives in /app/.wrangler: mount a volume there to keep people across restarts.
# schema.sql only creates what is missing, so running it on every start is safe.
CMD npm run db:local && npx wrangler dev --ip 0.0.0.0 --port 8787
