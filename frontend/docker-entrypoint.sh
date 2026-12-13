#!/bin/sh
set -eu

APP_VERSION="${APP_VERSION:-v0.0.4}"
APP_ENV="${APP_ENV:-${REACT_APP_APP_ENV:-development}}"
PUBLIC_URL="${PUBLIC_URL:-${FRONTEND_URL:-}}"

if ! printf '%s\n' "$APP_VERSION" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'; then
  echo "[tfgen] Invalid APP_VERSION='$APP_VERSION'; use vMAJOR.MINOR.PATCH" >&2
  exit 1
fi

case "$APP_ENV" in
  dev) APP_ENV="development" ;;
  test) APP_ENV="testing" ;;
  stage) APP_ENV="staging" ;;
  prod) APP_ENV="production" ;;
esac

case "$APP_ENV" in
  development|testing|staging|production|qa|sandbox) ;;
  *)
    echo "[tfgen] Invalid APP_ENV='$APP_ENV'; use development, testing, staging, or production" >&2
    exit 1
    ;;
esac

if [ "${APP_VERSION#v}" = "$APP_VERSION" ]; then
  APP_VERSION="v${APP_VERSION}"
fi

cat > /usr/share/nginx/html/runtime-config.js <<EOF
window.__APP_CONFIG__ = Object.freeze({
  appVersion: "${APP_VERSION}",
  appEnv: "${APP_ENV}",
  publicUrl: "${PUBLIC_URL}"
});
EOF

exec nginx -g 'daemon off;'
