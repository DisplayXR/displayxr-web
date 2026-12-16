// inline3d-platform.js: which platform the page runs on, for the few places where it matters. Internal.

/**
 * Is this an Android device? `navigator.userAgentData.platform` where it exists (it survives
 * "request desktop site"), else the user-agent string. Pure.
 * @param {any} nav  a navigator (or null)
 */
export function isAndroid(nav) {
  if (!nav) return false;
  const p = nav.userAgentData && nav.userAgentData.platform;
  if (typeof p === 'string' && p) return p === 'Android';
  return /\bAndroid\b/i.test(String(nav.userAgent || ''));
}
