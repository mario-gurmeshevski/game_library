#!/bin/sh
set -e

mkdir -p /app/data || true

node /app/import-dats.mjs

exec node server.js
