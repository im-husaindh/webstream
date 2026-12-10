# Runs webStream on your own machine or server with wrangler's local runtime.
# The Cloudflare route in the README is still the free hosted option.
FROM node:22-slim
WORKDIR /app
# wrangler's runtime refuses to start without CA certificates, which the slim image lacks.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
ENV WRANGLER_SEND_METRICS=false
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
EXPOSE 8787
# The database lives in /app/.wrangler: mount a volume there to keep people across restarts.
# schema.sql only creates what is missing, so running it on every start is safe.
# Here the app sits behind Caddy and Tailscale Funnel, which pass the visitor's address in X-Forwarded-For.
CMD npm run db:local && npx wrangler dev --ip 0.0.0.0 --port 8787 --var CLIENT_IP_HEADER:X-Forwarded-For
