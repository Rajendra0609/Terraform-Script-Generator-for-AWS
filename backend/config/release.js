'use strict';

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ENV_RE = /^[a-z][a-z0-9_-]{0,31}$/;

const ENVIRONMENT_ALIASES = Object.freeze({
  dev: 'development',
  develop: 'development',
  development: 'development',
  test: 'testing',
  testing: 'testing',
  stage: 'staging',
  staging: 'staging',
  prod: 'production',
  production: 'production',
});

function normalizeAppVersion(value) {
  const raw = String(value || '').trim();
  if (!raw) {
    throw new Error('[CONFIG] APP_VERSION must not be empty.');
  }

  if (!SEMVER_RE.test(raw)) {
    throw new Error(
      `[CONFIG] Invalid APP_VERSION "${raw}". Use semantic versions starting with v, for example v0.0.1.`
    );
  }

  return raw.startsWith('v') ? raw : `v${raw}`;
}

function normalizeAppEnvironment(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) {
    throw new Error('[CONFIG] APP_ENV must not be empty.');
  }

  if (!ENV_RE.test(raw)) {
    throw new Error(
      `[CONFIG] Invalid deployment environment "${raw}". Use development, testing, staging, or production.`
    );
  }

  return ENVIRONMENT_ALIASES[raw] || raw;
}

function readAppVersion() {
  const configured = process.env.APP_VERSION
    || process.env.RELEASE_VERSION
    || process.env.VERSION;

  if (configured) {
    return normalizeAppVersion(configured);
  }

  try {
    const pkg = require('../package.json');
    if (pkg && pkg.version) {
      return normalizeAppVersion(pkg.version);
    }
  } catch (_) {
    // The hard-coded baseline keeps health and tracing useful in a minimal image.
  }

  return 'v0.0.1';
}

function readAppEnvironment() {
  const configured = process.env.APP_ENV
    || process.env.DEPLOYMENT_ENV
    || process.env.ENVIRONMENT
    || process.env.NODE_ENV;

  return normalizeAppEnvironment(configured || 'development');
}

const APP_VERSION = readAppVersion();
const APP_ENV = readAppEnvironment();

module.exports = Object.freeze({
  APP_VERSION,
  APP_ENV,
  normalizeAppVersion,
  normalizeAppEnvironment,
  releaseMetadata: Object.freeze({
    version: APP_VERSION,
    environment: APP_ENV,
  }),
});
