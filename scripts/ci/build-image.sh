#!/bin/sh
# Builds the production backend image from the same Dockerfile and build
# context as the Render service (./apps/food-waste-backend/Dockerfile, context
# at the repository root), then runs real work through the native modules the
# API loads in production.
#
# Why this job exists: Render builds its own image from source. Since CI moved
# to GitLab, nothing else built the artifact that ships, so a Dockerfile-only
# defect passed every other gate. The Dockerfile records one that shipped
# before: the zstd addon was missing, and the container could not run a single
# query.
#
# Nothing is pushed. The image lives only for the length of the job.
set -eu

image="tftw-backend-ci:${CI_COMMIT_SHORT_SHA:-local}"

# The dind service generates its TLS certificates on start, so the first client
# call can race it. Wait up to 60 s by the clock; each probe is capped so a
# daemon that never answers cannot stretch the wait to the job timeout.
deadline=$(($(date +%s) + 60))
until timeout 5 docker info >/dev/null 2>&1; do
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo 'Docker daemon did not become ready within 60 s.' >&2
    docker info
    exit 1
  fi
  sleep 2
done

docker build \
  --file apps/food-waste-backend/Dockerfile \
  --label "org.opencontainers.image.revision=${CI_COMMIT_SHA:-unknown}" \
  --tag "$image" \
  .

# Each module is resolved the way the API reaches it. `mongodb` is not a
# production dependency of the backend: the API gets the driver through
# mongoose, and zstd is a peer of that driver. argon2 hashes every password,
# zstd compresses every Mongo connection, sharp processes uploaded images, and
# the Sentry profiler is loaded at boot by sentry.service.ts.
docker run --rm "$image" node -e "
  const mongodb = require.resolve('mongodb', { paths: [require.resolve('mongoose')] });
  const zstd = require(require.resolve('@mongodb-js/zstd', { paths: [mongodb] }));
  const sharp = require('sharp');
  require('@sentry/profiling-node');
  Promise.all([
    require('argon2').hash('ci-smoke'),
    zstd.compress(Buffer.from('ci-smoke')).then(packed => zstd.decompress(packed)),
    sharp({ create: { width: 1, height: 1, channels: 3, background: { r: 0, g: 0, b: 0 } } })
      .png()
      .toBuffer(),
  ]).then(([hash, plain, png]) => {
    if (!hash.includes('argon2') || plain.toString() !== 'ci-smoke' || png.length === 0) {
      throw new Error('a native module returned an unexpected result');
    }
    console.log('native modules work: argon2 hash, zstd round trip, sharp encode, Sentry profiler loads');
  }).catch(error => {
    console.error(error);
    process.exit(1);
  });
"
