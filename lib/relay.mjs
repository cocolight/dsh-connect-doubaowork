/**
 * Browser CDP relay fallback contract.
 *
 * When the direct fast path encounters `710022004`, this module provides a
 * real-browser fallback so TLS/HTTP2/a_bogus signatures match the official client.
 * v0.1.0 implements local Chromium/profile detection and the relay hook contract;
 * full DOM/CDP stream driving is plugged in during live browser integration.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { UpstreamError } from './upstream.mjs'

export function defaultBrowserProfileDir() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'doubaowork-browser-profile')
}

export function relayAvailability({ profileDir = defaultBrowserProfileDir(), browserExecutable } = {}) {
  const hasCookies = existsSync(join(profileDir, 'Default', 'Network', 'Cookies'))
    || existsSync(join(profileDir, 'Default', 'Cookies'))
  const hasBrowser = Boolean(browserExecutable && existsSync(browserExecutable))
  return {
    available: hasCookies,
    hasCookies,
    hasBrowser,
    profileDir,
  }
}

export async function openRelayCompletion(_account, _request, options = {}) {
  if (typeof options.relayImpl === 'function') {
    const res = await options.relayImpl(_account, _request, options)
    return { ...res, transport: 'relay' }
  }
  throw new UpstreamError(
    '直连触发风控，当前环境尚未挂载浏览器 CDP 中继实现，请在官方页面完成人工验证后解除熔断。',
    { code: 'RELAY_UNAVAILABLE', kind: 'risk', local: true },
  )
}
