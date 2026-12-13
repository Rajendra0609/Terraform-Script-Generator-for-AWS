import { APP_VERSION as buildVersion, APP_ENV as buildEnvironment } from './version';

function readRuntimeConfig() {
  if (typeof window === 'undefined' || !window.__APP_CONFIG__) {
    return {};
  }
  return window.__APP_CONFIG__;
}

const runtimeConfig = readRuntimeConfig();

export const APP_VERSION = runtimeConfig.appVersion || buildVersion;
export const APP_ENV = runtimeConfig.appEnv || buildEnvironment;
export const PUBLIC_URL = runtimeConfig.publicUrl || '';
