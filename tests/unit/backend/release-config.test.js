'use strict';

const releasePath = '../../../backend/config/release';

describe('deployment release configuration', () => {
  const keys = [
    'APP_VERSION',
    'APP_ENV',
    'DEPLOYMENT_ENV',
    'ENVIRONMENT',
    'NODE_ENV',
    'RELEASE_VERSION',
    'VERSION',
  ];
  const previous = {};

  beforeEach(() => {
    for (const key of keys) {
      previous[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    jest.resetModules();
    for (const key of keys) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  });

  test('accepts v-prefixed versions and normalizes environment aliases', () => {
    process.env.APP_VERSION = 'v0.0.1';
    process.env.APP_ENV = 'test';

    jest.resetModules();
    const release = require(releasePath);

    expect(release.APP_VERSION).toBe('v0.0.1');
    expect(release.APP_ENV).toBe('testing');
    expect(release.releaseMetadata).toEqual({
      version: 'v0.0.1',
      environment: 'testing',
    });
  });

  test('adds the v prefix to an otherwise valid semantic version', () => {
    process.env.APP_VERSION = '1.2.3';
    process.env.APP_ENV = 'prod';

    jest.resetModules();
    const release = require(releasePath);

    expect(release.APP_VERSION).toBe('v1.2.3');
    expect(release.APP_ENV).toBe('production');
  });

  test('rejects an invalid app version', () => {
    process.env.APP_VERSION = 'release-one';

    jest.resetModules();
    expect(() => require(releasePath)).toThrow(/Invalid APP_VERSION/);
  });

  test('rejects an invalid app environment', () => {
    process.env.APP_ENV = 'blue green';

    jest.resetModules();
    expect(() => require(releasePath)).toThrow(/Invalid deployment environment/);
  });
});
