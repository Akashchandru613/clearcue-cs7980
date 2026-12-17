# The lab as a container, for hosting it where VOICE (voice-sim.org) can embed it over HTTPS:
# Google Cloud Run, AWS App Runner, Fly.io… The host provides HTTPS and WebSockets; settings come from
# environment variables (the same names as .env), never from a file baked into the image.
#
#   docker build -t vovipa .
#   docker run -p 8080:8080 --env-file .env -e ACCESS_KEY=… vovipa
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js recordings.js classroom.js analysis.js vidu.js liveavatar.js disclaimer-guard.js speech-pacing.js ./
COPY public ./public
COPY assets/maria-reference ./assets/maria-reference
COPY assets/ben-reference ./assets/ben-reference
EXPOSE 8080
CMD ["node", "server.js"]
