(function initBsrContentScript() {
  if (globalThis.__BSR_CONTENT_SCRIPT_LOADED__) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message.type === 'PING_CONTENT_SCRIPT') {
        sendResponse({ ok: true, url: location.href });
        return true;
      }
    });
    return;
  }
  globalThis.__BSR_CONTENT_SCRIPT_LOADED__ = true;

const RECORD_CLICKABLE_TAGS = new Set(['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA']);
const REDACTED_TYPES = new Set(['password', 'hidden', 'file']);
const SENSITIVE_KEYWORDS = [
  'pass', 'token', 'secret', 'otp', 'captcha', 'cvv', 'card', 'ssn'
];

const BANNER_ID = 'bsr-recording-banner';

if (typeof bsrConsole !== 'undefined') {
  bsrConsole.installHooks('content');
}

let replaying = false;
const pendingEvents = [];

function isReplayActive() {
  return replaying;
}

function eventTarget(e) {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  return path[0] || e.target;
}

function isTextField(el) {
  if (!(el instanceof Element)) return false;
  return el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el.isContentEditable && el.getAttribute('contenteditable') !== 'false');
}

function findClickTarget(el) {
  let current = el;
  while (current && current !== document.documentElement) {
    if (RECORD_CLICKABLE_TAGS.has(current.tagName)) return current;
    if (current.getAttribute?.('role') === 'button') return current;
    current = current.parentElement;
  }
  return el;
}

function getSelector(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return '';

  if (el.id) {
    return '#' + CSS.escape(el.id);
  }

  const name = el.getAttribute('name');
  if (name) {
    return `${el.tagName.toLowerCase()}[name="${name.replace(/"/g, '\\"')}"]`;
  }

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) {
    return `${el.tagName.toLowerCase()}[aria-label="${ariaLabel.replace(/"/g, '\\"')}"]`;
  }

  const parts = [];
  let node = el;
  while (node && node.nodeType === Node.ELEMENT_NODE && node.tagName !== 'HTML') {
    let part = node.tagName.toLowerCase();
    const parent = node.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter(
        (child) => child.tagName === node.tagName
      );
      if (siblings.length > 1) {
        part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }
    }
    parts.unshift(part);
    node = parent;
  }
  return parts.join(' > ');
}

function getElementText(el) {
  const text = (el.innerText || el.textContent || '').trim();
  return text.slice(0, 200);
}

function shouldRedactValue(el) {
  const type = (el.type || '').toLowerCase();
  if (REDACTED_TYPES.has(type)) return true;

  const haystack = [el.id, el.name, el.className]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return SENSITIVE_KEYWORDS.some((keyword) => haystack.includes(keyword));
}

function getValue(el) {
  if (shouldRedactValue(el)) return '[REDACTED]';
  if (el.isContentEditable) return (el.textContent || '').trim();
  return String(el.value ?? '');
}

function flushPendingEvents() {
  if (typeof globalThis.isExtensionContextValid === 'function' && !globalThis.isExtensionContextValid()) {
    pendingEvents.length = 0;
    return;
  }

  while (pendingEvents.length) {
    const event = pendingEvents.shift();
    try {
      chrome.runtime.sendMessage({ type: 'RECORDER_EVENT', event }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      pendingEvents.unshift(event);
      return;
    }
  }
}

function sendEvent(event) {
  if (isReplayActive()) return;
  pendingEvents.push(event);
  flushPendingEvents();
}

function baseEvent(type, el) {
  const selectors = typeof globalThis.buildSelectorList === 'function'
    ? globalThis.buildSelectorList(el)
    : [];
  const selector = selectors[0] || getSelector(el);

  return {
    type,
    timestamp: Date.now(),
    url: location.href,
    title: document.title,
    selector,
    selectors: selectors.length ? selectors : (selector ? [selector] : []),
    tag: el.tagName.toLowerCase(),
    text: getElementText(el)
  };
}

function recordSubmitAction(e) {
  const el = eventTarget(e);
  if (!isTextField(el)) return;

  sendEvent({
    ...baseEvent('submit', el),
    action: 'enter',
    value: getValue(el)
  });
}

let lastPointerDown = { selector: '', time: 0 };

function recordPointerAction(e) {
  const el = eventTarget(e);
  if (!(el instanceof Element)) return;

  const target = findClickTarget(el);
  const selectors = typeof globalThis.buildSelectorList === 'function'
    ? globalThis.buildSelectorList(target)
    : [];
  const selector = selectors[0] || getSelector(target);
  const now = Date.now();

  if (selector && selector === lastPointerDown.selector && now - lastPointerDown.time < 450) {
    return;
  }

  lastPointerDown = { selector, time: now };

  const anchor = target instanceof HTMLAnchorElement
    ? target
    : target.closest?.('a');
  const opensNewTab = !!(
    anchor &&
    (anchor.target === '_blank' ||
      e.metaKey ||
      e.ctrlKey ||
      (anchor.target && anchor.target !== '_self'))
  );

  sendEvent({
    ...baseEvent('click', target),
    x: e.clientX,
    y: e.clientY,
    trigger: 'mousedown',
    opensNewTab,
    linkHref: anchor?.href || null
  });
}

function recordDoubleClickAction(e) {
  const el = eventTarget(e);
  if (!(el instanceof Element)) return;

  const target = findClickTarget(el);
  lastPointerDown = { selector: '', time: 0 };

  sendEvent({
    ...baseEvent('dblclick', target),
    x: e.clientX,
    y: e.clientY,
    trigger: 'dblclick'
  });
}

function recordInputAction(e) {
  const el = eventTarget(e);
  if (!isTextField(el)) return;
  if (e.type === 'beforeinput' && !el.isContentEditable) return;
  if (e.type === 'input' && el.isContentEditable) return;

  sendEvent({
    ...baseEvent('input', el),
    value: getValue(el)
  });
}

function recordChangeAction(e) {
  const el = eventTarget(e);
  if (!isTextField(el)) return;

  sendEvent({
    ...baseEvent('change', el),
    value: getValue(el)
  });
}

function showRecordingBanner() {
  if (document.getElementById(BANNER_ID)) return;

  const banner = document.createElement('div');
  banner.id = BANNER_ID;
  banner.textContent = '● Recording — Browser Skill Recorder';
  Object.assign(banner.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    right: '0',
    zIndex: '2147483647',
    padding: '8px 12px',
    background: '#d93025',
    color: '#fff',
    font: '600 13px/1.4 system-ui, sans-serif',
    textAlign: 'center',
    boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
    pointerEvents: 'none'
  });
  document.documentElement.appendChild(banner);
}

function hideRecordingBanner() {
  document.getElementById(BANNER_ID)?.remove();
}

if (!globalThis.__BSR_MSG_HANDLER__) {
  globalThis.__BSR_MSG_HANDLER__ = true;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === 'PING_CONTENT_SCRIPT') {
      sendResponse({ ok: true, url: location.href });
      return true;
    }

    if (message.type === 'RECORDING_STATE') {
      if (message.recording) showRecordingBanner();
      else hideRecordingBanner();
      return;
    }

    if (message.type === 'REPLAY_STATE') {
      replaying = !!message.replaying;
      if (!replaying) hideReplayBanner();
      return;
    }

    if (message.type === 'REPLAY_STEP') {
      (async () => {
        try {
          showReplayBanner(`Replaying step ${message.index + 1}/${message.total}: ${message.step.type}`);
          const result = await executeReplayStep(message.step, {
            nextStep: message.nextStep,
            dynamicPage: message.dynamicPage
          });
          sendResponse(result);
        } catch (error) {
          hideReplayBanner();
          if (typeof bsrConsole !== 'undefined') {
            bsrConsole.error('content/replay', error.message, error.stack);
          }
          sendResponse({ ok: false, error: error.message });
        }
      })();
      return true;
    }

    if (message.type === 'REPLAY_DONE') {
      hideReplayBanner();
      return;
    }
  });

  chrome.storage.local.get(['recording'], (data) => {
    if (chrome.runtime.lastError) return;
    if (data.recording) showRecordingBanner();
  });
}

if (!globalThis.__BSR_RECORDER_INITIALIZED__) {
  globalThis.__BSR_RECORDER_INITIALIZED__ = true;

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    recordPointerAction(e);
  }, true);

  document.addEventListener('dblclick', (e) => {
    if (e.button !== 0) return;
    recordDoubleClickAction(e);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.shiftKey) return;
    recordSubmitAction(e);
  }, true);

  document.addEventListener('beforeinput', recordInputAction, true);
  document.addEventListener('input', recordInputAction, true);
  document.addEventListener('change', recordChangeAction, true);

  window.addEventListener('pagehide', flushPendingEvents, true);
}
})();
