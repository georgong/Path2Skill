function isHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

function isNewTabUrl(url) {
  if (!url || typeof url !== 'string') return false;

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'chrome:') return false;
    return parsed.hostname === 'newtab' || parsed.hostname === 'new-tab-page';
  } catch {
    return /^chrome:\/\/(newtab|new-tab-page)\/?$/i.test(url);
  }
}

function isSupportedTabUrl(url) {
  return isHttpUrl(url) || isNewTabUrl(url);
}

function formatTabLabel(url) {
  if (!url) return 'unknown';
  if (isNewTabUrl(url)) return 'New Tab';
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function normalizePageUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/$/, '') || '/'}`;
  } catch {
    return url;
  }
}

function startPagesMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (isNewTabUrl(a) && isNewTabUrl(b)) return true;
  return normalizePageUrl(a) === normalizePageUrl(b);
}

if (typeof globalThis !== 'undefined') {
  globalThis.isHttpUrl = isHttpUrl;
  globalThis.isNewTabUrl = isNewTabUrl;
  globalThis.isSupportedTabUrl = isSupportedTabUrl;
  globalThis.formatTabLabel = formatTabLabel;
  globalThis.startPagesMatch = startPagesMatch;
}
