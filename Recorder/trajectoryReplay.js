(function initBsrTrajectoryReplay() {
  if (globalThis.__bsrTrajectoryReplayLoaded) return;
  globalThis.__bsrTrajectoryReplayLoaded = true;

const REPLAY_BANNER_ID = 'bsr-replay-banner';
const CLICKABLE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stepDelayMs(previousStep, currentStep) {
  if (!currentStep?.timestamp) return 0;
  if (!previousStep?.timestamp) return 0;

  const delta = currentStep.timestamp - previousStep.timestamp;
  return Math.max(0, delta);
}

function queryElement(selector) {
  if (!selector) return null;
  return queryDeepSelector(selector);
}

function queryDeepSingle(selector, root = document) {
  try {
    const direct = root.querySelector?.(selector);
    if (direct) return direct;
  } catch {
    // Invalid selector for this root
  }

  const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
  for (const node of nodes) {
    if (node.shadowRoot) {
      const found = queryDeepSingle(selector, node.shadowRoot);
      if (found) return found;
    }
  }

  return null;
}

function queryDeepSelector(selector) {
  if (!selector) return null;

  for (const part of selector.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const found = queryDeepSingle(trimmed);
    if (found) return found;
  }

  return null;
}

const TEST_ID_ATTRIBUTES = [
  'data-testid',
  'data-test',
  'data-qa',
  'data-cy',
  'data-test-id',
  'data-qa-id',
  'data-testing'
];

function escapeSelectorAttr(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function cssEscapeValue(value) {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(value) : escapeSelectorAttr(value);
}

function buildCssPathSelector(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return '';

  if (el.id) {
    return `#${cssEscapeValue(el.id)}`;
  }

  const name = el.getAttribute('name');
  if (name) {
    return `${el.tagName.toLowerCase()}[name="${escapeSelectorAttr(name)}"]`;
  }

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) {
    return `${el.tagName.toLowerCase()}[aria-label="${escapeSelectorAttr(ariaLabel)}"]`;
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

function accessibleName(el) {
  if (!(el instanceof Element)) return '';

  const aria = el.getAttribute('aria-label');
  if (aria?.trim()) return aria.trim();

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const label = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim())
      .filter(Boolean)
      .join(' ');
    if (label) return label;
  }

  if (el.labels?.length) {
    const labelText = el.labels[0].textContent?.trim();
    if (labelText) return labelText;
  }

  const text = (el.innerText || el.textContent || '').trim();
  return primaryLinkText(text);
}

function buildAriaSelector(el) {
  const name = accessibleName(el);
  if (!name) return null;
  const safe = name.split('\n').map((line) => line.trim()).find(Boolean)?.slice(0, 120);
  return safe ? `aria/${safe}` : null;
}

function countTextMatches(text) {
  const needle = primaryLinkText(text).toLowerCase();
  if (!needle) return 0;

  let count = 0;
  const nodes = document.querySelectorAll('a, button, input, textarea, label, [role="button"], [role="link"], [role="textbox"]');
  for (const node of nodes) {
    const candidate = primaryLinkText((node.innerText || node.textContent || node.value || '').trim()).toLowerCase();
    if (candidate === needle || candidate.includes(needle) || needle.includes(candidate)) {
      count += 1;
    }
  }
  return count;
}

function buildTextSelector(el) {
  const text = primaryLinkText((el.innerText || el.textContent || '').trim());
  if (!text || text.length > 120) return null;
  if (countTextMatches(text) !== 1) return null;
  return `text/${text}`;
}

function buildXPathSelector(el) {
  const parts = [];
  let node = el;
  while (node && node.nodeType === Node.ELEMENT_NODE) {
    let index = 1;
    let sibling = node.previousElementSibling;
    while (sibling) {
      if (sibling.tagName === node.tagName) index += 1;
      sibling = sibling.previousElementSibling;
    }
    parts.unshift(`${node.tagName.toLowerCase()}[${index}]`);
    node = node.parentElement;
  }
  return parts.length ? `xpath//${parts.join('/')}` : null;
}

function buildSelectorList(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return [];

  const selectors = [];
  const seen = new Set();
  const add = (selector) => {
    if (selector && !seen.has(selector)) {
      seen.add(selector);
      selectors.push(selector);
    }
  };

  for (const attr of TEST_ID_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value) add(`[${attr}="${escapeSelectorAttr(value)}"]`);
  }

  if (el.id && !/^(\d|:)/.test(el.id)) {
    add(`#${cssEscapeValue(el.id)}`);
  }

  add(buildAriaSelector(el));

  const name = el.getAttribute('name');
  if (name) add(`${el.tagName.toLowerCase()}[name="${escapeSelectorAttr(name)}"]`);

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) {
    add(`${el.tagName.toLowerCase()}[aria-label="${escapeSelectorAttr(ariaLabel)}"]`);
  }

  add(buildCssPathSelector(el));
  add(buildTextSelector(el));
  add(buildXPathSelector(el));

  return selectors;
}

function stepSelectorCandidates(step) {
  const candidates = [];
  const seen = new Set();
  const add = (selector) => {
    if (selector && !seen.has(selector)) {
      seen.add(selector);
      candidates.push(selector);
    }
  };

  if (Array.isArray(step.selectors)) {
    for (const selector of step.selectors) add(selector);
  }
  add(step.selector);
  return candidates;
}

function queryAriaSelector(namePart) {
  const needle = namePart.trim().toLowerCase();
  if (!needle) return null;

  const nodes = document.querySelectorAll('a, button, input, textarea, select, [role]');
  let best = null;
  let bestScore = 0;

  for (const node of nodes) {
    const name = accessibleName(node).toLowerCase();
    if (!name) continue;

    let score = 0;
    if (name === needle) score = 100;
    else if (name.includes(needle) || needle.includes(name)) score = 70;

    if (score > bestScore) {
      bestScore = score;
      best = node;
    }
  }

  return bestScore >= 70 ? best : null;
}

function queryTextSelector(textPart) {
  const needle = primaryLinkText(textPart).toLowerCase();
  if (!needle) return null;

  const nodes = document.querySelectorAll('a, button, input, textarea, label, [role="button"], [role="link"], [role="textbox"]');
  for (const node of nodes) {
    const candidate = primaryLinkText((node.innerText || node.textContent || node.value || '').trim()).toLowerCase();
    if (candidate === needle || candidate.includes(needle)) return node;
  }
  return null;
}

function queryXPathSelector(xpathPart) {
  const path = xpathPart.startsWith('//') ? xpathPart : `/${xpathPart}`;
  try {
    const result = document.evaluate(
      path,
      document,
      null,
      XPathResult.FIRST_ORDERED_NODE_TYPE,
      null
    );
    return result.singleNodeValue;
  } catch {
    return null;
  }
}

function queryByRecorderSelector(selector) {
  if (!selector) return null;

  if (selector.startsWith('aria/')) {
    return queryAriaSelector(selector.slice(5));
  }
  if (selector.startsWith('text/')) {
    return queryTextSelector(selector.slice(5));
  }
  if (selector.startsWith('xpath/')) {
    return queryXPathSelector(selector.slice(6));
  }
  if (selector.startsWith('pierce/')) {
    return queryDeepSelector(selector.slice(7));
  }

  return queryDeepSelector(selector);
}

function findElementBySelectors(step) {
  for (const selector of stepSelectorCandidates(step)) {
    const el = queryByRecorderSelector(selector);
    if (el) {
      const kind = selector.includes('/') ? selector.split('/')[0] : 'css';
      return { el, method: kind };
    }
  }
  return { el: null, method: null };
}

function getSearchHomeUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes('google.')) {
      return `${parsed.protocol}//www.google.com/`;
    }
    if (parsed.hostname.includes('bing.com')) {
      return 'https://www.bing.com/';
    }
    if (parsed.hostname.includes('duckduckgo.com')) {
      return 'https://duckduckgo.com/';
    }
    return `${parsed.origin}/`;
  } catch {
    return 'https://www.google.com/';
  }
}

function searchQueryFromUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get('q') ||
      parsed.searchParams.get('p') ||
      parsed.searchParams.get('search');
  } catch {
    return null;
  }
}

function isFillLike(step) {
  return step && (step.type === 'fill' || step.type === 'input' || step.type === 'change');
}

function fillFieldKey(step) {
  return `${step.url || ''}\0${step.selector || ''}`;
}

function normalizeRecordedSteps(steps) {
  const normalized = [];
  const lastFillIndexByKey = new Map();
  let lastCommittedValue = null;

  for (const step of steps) {
    if (isFillLike(step)) {
      const key = fillFieldKey(step);
      const existingIndex = lastFillIndexByKey.get(key);
      if (existingIndex !== undefined && isFillLike(normalized[existingIndex])) {
        normalized[existingIndex] = {
          ...normalized[existingIndex],
          ...step,
          type: 'fill',
          timestamp: step.timestamp
        };
        lastCommittedValue = step.value ?? '';
        continue;
      }

      lastFillIndexByKey.set(key, normalized.length);
      lastCommittedValue = step.value ?? '';
      normalized.push({ ...step, type: 'fill' });
      continue;
    }

    if (step.type === 'change' && (step.value ?? '') === (lastCommittedValue ?? '')) {
      continue;
    }

    if (step.type === 'submit') {
      lastCommittedValue = step.value ?? '';
    }

    normalized.push(step);
  }

  return normalized;
}

function collapseDoubleClickSteps(steps) {
  const normalized = [];

  for (const step of steps) {
    if (step.type === 'dblclick') {
      while (normalized.length) {
        const last = normalized[normalized.length - 1];
        if (last.type === 'click' && last.selector === step.selector) {
          normalized.pop();
          continue;
        }
        break;
      }
      normalized.push(step);
      continue;
    }

    normalized.push(step);
  }

  return normalized;
}

function normalizeRecordedStepsWithGestures(steps) {
  return collapseDoubleClickSteps(normalizeRecordedSteps(steps));
}

function skipChangeSteps(steps, fromIndex) {
  let index = fromIndex;
  while (index < steps.length && steps[index]?.type === 'change') {
    index += 1;
  }
  return index;
}

function hadSubmitForQuery(steps, beforeIndex, query) {
  for (let j = beforeIndex - 1; j >= 0; j--) {
    const prev = steps[j];
    if (prev.type === 'navigation') return false;
    if (prev.type === 'submit' && prev.value === query) return true;
  }
  return false;
}

function expandSearchFlow(expanded, fillStep, submitStep, navStep, clickStep) {
  const query = searchQueryFromUrl(navStep.url);
  if (!query || query !== fillStep.value) return false;

  const homeUrl = getSearchHomeUrl(navStep.url);
  const baseTs = fillStep.timestamp || navStep.timestamp || Date.now();

  expanded.push({ type: 'navigation', url: homeUrl, timestamp: baseTs - 3 });
  expanded.push({
    ...fillStep,
    type: 'fill',
    url: homeUrl,
    timestamp: baseTs - 2,
    selector: fillStep.selector || 'textarea[name="q"], input[name="q"], input[type="search"]'
  });

  if (clickStep) {
    expanded.push({ ...clickStep, url: homeUrl, timestamp: clickStep.timestamp ?? baseTs - 1 });
  }

  if (submitStep) {
    expanded.push({ ...submitStep, url: homeUrl, timestamp: submitStep.timestamp ?? baseTs - 1 });
  } else {
    expanded.push({
      type: 'submit',
      action: 'enter',
      url: homeUrl,
      timestamp: baseTs - 1,
      selector: fillStep.selector,
      tag: fillStep.tag,
      text: fillStep.text,
      value: fillStep.value
    });
  }

  expanded.push({ ...navStep, timestamp: navStep.timestamp ?? baseTs });
  return true;
}

function compileReplaySteps(steps) {
  const source = normalizeRecordedStepsWithGestures(steps);
  const expanded = [];

  for (let i = 0; i < source.length; i++) {
    const step = source[i];
    const next = source[i + 1];

    if (isFillLike(step) && step.value && next?.type === 'submit') {
      const navIndex = skipChangeSteps(source, i + 2);
      const navStep = source[navIndex];
      if (navStep?.type === 'navigation') {
        if (expandSearchFlow(expanded, step, next, navStep, null)) {
          i = navIndex;
          continue;
        }
      }
    }

    if (isFillLike(step) && step.value && next?.type === 'click') {
      const navIndex = skipChangeSteps(source, i + 2);
      const navStep = source[navIndex];
      if (navStep?.type === 'navigation') {
        if (expandSearchFlow(expanded, step, null, navStep, next)) {
          i = navIndex;
          continue;
        }
      }
    }

    if (isFillLike(step) && step.value && next?.type === 'navigation' && next.url) {
      const query = searchQueryFromUrl(next.url);
      if (query && query === step.value && !hadSubmitForQuery(source, i, query)) {
        if (expandSearchFlow(expanded, step, null, next, null)) {
          i += 1;
          continue;
        }
      }
    }

    expanded.push(step);
  }

  return expanded;
}

function getReplayStepCount(steps) {
  const list = Array.isArray(steps)
    ? steps
    : steps?.rawTrajectory || steps?.trajectory || steps?.cleanTrajectory || [];
  return compileReplaySteps(list).length;
}

function urlsMatch(a, b) {
  if (!a || !b) return false;
  try {
    const left = new URL(a);
    const right = new URL(b);
    const normalize = (url) => `${url.origin}${url.pathname.replace(/\/$/, '') || '/'}`;
    return normalize(left) === normalize(right);
  } catch {
    return a === b;
  }
}

function primaryLinkText(text) {
  if (!text) return '';
  return text.split('\n').map((line) => line.trim()).find(Boolean) || '';
}

function findClickableAncestor(el) {
  let current = el;
  while (current && current !== document.documentElement) {
    if (CLICKABLE_TAGS.has(current.tagName)) return current;
    current = current.parentElement;
  }
  return el;
}

function findLinkByText(text) {
  const needle = primaryLinkText(text).toLowerCase();
  if (!needle) return null;

  const links = document.querySelectorAll('a[href]');
  let best = null;
  let bestScore = 0;

  for (const link of links) {
    const linkText = (link.innerText || link.textContent || '').trim();
    if (!linkText) continue;
    const firstLine = primaryLinkText(linkText).toLowerCase();
    const fullText = linkText.toLowerCase();

    let score = 0;
    if (firstLine === needle) score = 100;
    else if (firstLine.includes(needle) || needle.includes(firstLine)) score = 80;
    else if (fullText.includes(needle)) score = 60;

    if (score > bestScore) {
      bestScore = score;
      best = link;
    }
  }

  return best;
}

function findLinkByHref(url) {
  if (!url) return null;

  try {
    const target = new URL(url);
    const links = document.querySelectorAll('a[href]');

    for (const link of links) {
      try {
        const href = new URL(link.href, location.href);
        if (urlsMatch(href.href, target.href)) return link;
        if (href.hostname === target.hostname) return link;
      } catch {
        // Ignore malformed href values
      }
    }
  } catch {
    return null;
  }

  return null;
}

function resolveClickTarget(step, nextStep) {
  let found = findElementBySelectors(step);
  if (found.el) {
    return { el: findClickableAncestor(found.el), method: found.method };
  }

  let el = null;

  if (typeof step.x === 'number' && typeof step.y === 'number') {
    el = document.elementFromPoint(step.x, step.y);
    if (el) {
      return { el: findClickableAncestor(el), method: 'coordinates' };
    }
  }

  if (step.tag === 'a' || step.tag === 'button') {
    el = findLinkByText(step.text);
    if (el) return { el, method: 'text' };
  }

  if (nextStep?.type === 'navigation' && nextStep.url) {
    el = findLinkByHref(nextStep.url);
    if (el) return { el, method: 'href' };
  }

  return { el: null, method: null };
}

function getNativeValueSetter(el) {
  if (el instanceof HTMLTextAreaElement) {
    return Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  }
  if (el instanceof HTMLInputElement) {
    return Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  }
  return null;
}

function setNativeValue(el, value) {
  const setter = getNativeValueSetter(el);
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
}

function parseNameFromSelector(selector) {
  const match = selector?.match(/\[name="([^"]+)"\]/);
  return match ? match[1] : null;
}

function resolveFillTarget(step) {
  const found = findElementBySelectors(step);
  if (found.el) return found;

  let el = null;
  const name = parseNameFromSelector(step.selector);
  if (name) {
    el = document.querySelector(`input[name="${CSS.escape(name)}"], textarea[name="${CSS.escape(name)}"]`);
    if (el) return { el, method: 'name' };
  }

  if (step.fieldKind === 'account') {
    el = document.querySelector(
      'input[type="email"], input[name*="email"], input[name*="user"], input[autocomplete="username"]'
    );
    if (el) return { el, method: 'account-hint' };
  }

  if (step.fieldKind === 'password') {
    el = document.querySelector('input[type="password"], input[autocomplete="current-password"]');
    if (el) return { el, method: 'password-hint' };
  }

  const hint = (step.text || '').trim().toLowerCase();
  if (hint) {
    const fields = document.querySelectorAll('input, textarea, [contenteditable="true"]');
    for (const field of fields) {
      const placeholder = (field.placeholder || '').toLowerCase();
      const aria = (field.getAttribute('aria-label') || '').toLowerCase();
      if (placeholder.includes(hint) || aria.includes(hint) || hint.includes(placeholder)) {
        return { el: field, method: 'hint' };
      }
    }
  }

  if (step.tag === 'textarea' || step.tag === 'input') {
    el = document.querySelector(`${step.tag}:not([type="hidden"])`);
    if (el) return { el, method: 'tag' };
  }

  const onGoogle = location.hostname.includes('google.');
  if (onGoogle) {
    el = queryDeepSelector(
      'textarea[name="q"], input[name="q"], input[type="search"], [role="combobox"] textarea, [role="combobox"] input'
    );
    if (el) return { el, method: 'google' };
  }

  const onGoogleSearch = /google\.[^/]+\/search/.test(location.href) ||
    /google\.[^/]+\/search/.test(step.url || '');
  if (onGoogleSearch) {
    el = queryDeepSelector('textarea[name="q"], input[name="q"], [role="combobox"] input');
    if (el) return { el, method: 'google-search' };
  }

  return { el: null, method: null };
}

function dispatchBeforeInput(el, value, inputType) {
  el.dispatchEvent(new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType,
    data: value
  }));
}

function dispatchInput(el, value, inputType) {
  el.dispatchEvent(new InputEvent('input', {
    bubbles: true,
    inputType,
    data: value
  }));
}

async function typeCharacterByCharacter(el, value) {
  setNativeValue(el, '');
  dispatchInput(el, '', 'deleteContentBackward');

  for (const char of value) {
    const next = el.value + char;
    setNativeValue(el, next);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: char, bubbles: true }));
    dispatchInput(el, char, 'insertText');
    el.dispatchEvent(new KeyboardEvent('keyup', { key: char, bubbles: true }));
    await sleep(25);
  }
}

async function fillElement(el, value) {
  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.click();
  await sleep(120);
  el.focus();
  el.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
  await sleep(80);

  if (el.isContentEditable) {
    el.textContent = value;
    dispatchInput(el, value, 'insertText');
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  if (el instanceof HTMLSelectElement) {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    throw new Error(`Unsupported fill element: ${el.tagName}`);
  }

  // Bulk fill — works on most native inputs and many framework-controlled fields
  setNativeValue(el, '');
  dispatchInput(el, '', 'deleteContentBackward');
  dispatchBeforeInput(el, value, 'insertFromPaste');
  setNativeValue(el, value);
  dispatchInput(el, value, 'insertFromPaste');
  el.dispatchEvent(new Event('change', { bubbles: true }));

  if (el.value !== value) {
    await typeCharacterByCharacter(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  if (el.value !== value) {
    throw new Error(`Value did not stick (expected ${value.length} chars, got ${el.value.length})`);
  }
}

async function submitSearch(step) {
  const { el, method } = resolveFillTarget(step);
  if (!el) {
    throw new Error(`Submit target not found: ${step.selector || step.tag || 'unknown'}`);
  }

  el.scrollIntoView({ block: 'center', inline: 'center' });
  el.focus();
  await sleep(120);

  if (step.action === 'click') {
    const button = queryDeepSelector(
      'input[name="btnK"], input[name="btnG"], button[type="submit"], [aria-label*="Search"]'
    );
    if (button) {
      button.click();
      return { ok: true, type: 'submit', method: 'button-click' };
    }
  }

  const enterInit = {
    key: 'Enter',
    code: 'Enter',
    keyCode: 13,
    which: 13,
    bubbles: true,
    cancelable: true
  };
  el.dispatchEvent(new KeyboardEvent('keydown', enterInit));
  el.dispatchEvent(new KeyboardEvent('keypress', enterInit));
  el.dispatchEvent(new KeyboardEvent('keyup', enterInit));

  const form = el.closest('form');
  if (form?.requestSubmit) form.requestSubmit();
  else if (form) form.submit();

  return { ok: true, type: 'submit', method: 'enter', fieldMethod: method };
}

async function performDoubleClick(el, step) {
  el.scrollIntoView({ block: 'center', inline: 'center' });
  await sleep(150);

  const clientX = typeof step?.x === 'number' ? step.x : el.getBoundingClientRect().left + 4;
  const clientY = typeof step?.y === 'number' ? step.y : el.getBoundingClientRect().top + 4;
  const eventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    detail: 2,
    button: 0,
    clientX,
    clientY
  };

  el.dispatchEvent(new MouseEvent('mousedown', { ...eventInit, detail: 1 }));
  el.dispatchEvent(new MouseEvent('mouseup', { ...eventInit, detail: 1 }));
  el.dispatchEvent(new MouseEvent('click', { ...eventInit, detail: 1 }));
  await sleep(40);
  el.dispatchEvent(new MouseEvent('mousedown', { ...eventInit, detail: 2 }));
  el.dispatchEvent(new MouseEvent('mouseup', eventInit));
  el.dispatchEvent(new MouseEvent('click', eventInit));
  el.dispatchEvent(new MouseEvent('dblclick', eventInit));

  return { ok: true };
}

function resolveAnchor(el) {
  if (el instanceof HTMLAnchorElement) return el;
  return el.closest?.('a[href]') || null;
}

async function performClick(el) {
  const target = findClickableAncestor(el);
  el.scrollIntoView({ block: 'center', inline: 'center' });
  await sleep(150);

  const anchor = resolveAnchor(target) || resolveAnchor(el);
  const href = anchor?.href || (target.tagName === 'A' ? target.href : null);
  const linkEl = anchor || (target.tagName === 'A' ? target : null);
  const targetAttr = linkEl?.getAttribute?.('target');
  const opensNewTab = !!(
    linkEl &&
    href &&
    (targetAttr === '_blank' ||
      (targetAttr && targetAttr.toLowerCase() !== '_self' && targetAttr.toLowerCase() !== ''))
  );

  (linkEl || target).click();

  return {
    navigates: !!href && !opensNewTab,
    opensNewTab: !!href && opensNewTab,
    url: href || location.href,
    linkHref: href || null
  };
}

async function executeReplayStep(step, context = {}) {
  switch (step.type) {
    case 'click': {
      const maxAttempts = context.dynamicPage ? 8 : 5;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const { el, method } = resolveClickTarget(step, context.nextStep);
        if (el) {
          const clickResult = await performClick(el);
          return {
            ok: true,
            type: 'click',
            method,
            navigates: clickResult.navigates,
            opensNewTab: clickResult.opensNewTab,
            url: clickResult.url,
            linkHref: clickResult.linkHref
          };
        }
        if (attempt < maxAttempts - 1) {
          await sleep(600);
        }
      }

      throw new Error(`Click target not found: ${step.selector || step.text || 'unknown'}`);
    }

    case 'dblclick': {
      const maxAttempts = context.dynamicPage ? 8 : 5;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const { el, method } = resolveClickTarget(step, context.nextStep);
        if (el) {
          const target = findClickableAncestor(el);
          await performDoubleClick(target, step);
          return {
            ok: true,
            type: 'dblclick',
            method
          };
        }
        if (attempt < maxAttempts - 1) {
          await sleep(600);
        }
      }

      throw new Error(`Double-click target not found: ${step.selector || step.text || 'unknown'}`);
    }

    case 'fill':
    case 'input':
    case 'change': {
      if (step.value === '[REDACTED]') {
        return { ok: true, type: step.type, skipped: true, reason: 'redacted' };
      }

      const maxAttempts = context.dynamicPage ? 8 : 5;
      let lastError = 'Fill target not found';

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const { el, method } = resolveFillTarget(step);
        if (!el) {
          lastError = `Fill target not found: ${step.selector || step.tag || 'unknown'}`;
          if (attempt < maxAttempts - 1) {
            await sleep(600);
            continue;
          }
          break;
        }

        try {
          await fillElement(el, step.value ?? '');
          return { ok: true, type: 'fill', method, length: (step.value ?? '').length };
        } catch (error) {
          lastError = error.message;
          if (attempt < maxAttempts - 1) {
            await sleep(600);
          }
        }
      }

      throw new Error(lastError);
    }

    case 'submit':
      return submitSearch(step);

    case 'navigation':
      return { ok: true, type: 'navigation', navigated: !urlsMatch(location.href, step.url), url: step.url };

    default:
      return { ok: true, type: step.type, skipped: true, reason: 'unsupported' };
  }
}

function showReplayBanner(text) {
  let banner = document.getElementById(REPLAY_BANNER_ID);
  if (!banner) {
    banner = document.createElement('div');
    banner.id = REPLAY_BANNER_ID;
    Object.assign(banner.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      right: '0',
      zIndex: '2147483647',
      padding: '8px 12px',
      background: '#1a73e8',
      color: '#fff',
      font: '600 13px/1.4 system-ui, sans-serif',
      textAlign: 'center',
      boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
      pointerEvents: 'none'
    });
    document.documentElement.appendChild(banner);
  }
  banner.textContent = text;
}

function hideReplayBanner() {
  document.getElementById(REPLAY_BANNER_ID)?.remove();
}

if (typeof globalThis !== 'undefined') {
  globalThis.sleep = sleep;
  globalThis.stepDelayMs = stepDelayMs;
  globalThis.urlsMatch = urlsMatch;
  globalThis.getSearchHomeUrl = getSearchHomeUrl;
  globalThis.searchQueryFromUrl = searchQueryFromUrl;
  globalThis.compileReplaySteps = compileReplaySteps;
  globalThis.getReplayStepCount = getReplayStepCount;
  globalThis.buildSelectorList = buildSelectorList;
  globalThis.findElementBySelectors = findElementBySelectors;
  globalThis.isFillLike = isFillLike;
  globalThis.executeReplayStep = executeReplayStep;
  globalThis.showReplayBanner = showReplayBanner;
  globalThis.hideReplayBanner = hideReplayBanner;
  globalThis.normalizeReplaySteps = typeof normalizeSteps === 'function'
    ? normalizeSteps
    : (data) => compileReplaySteps(
      Array.isArray(data) ? data : data?.rawTrajectory || data?.trajectory || data?.cleanTrajectory || []
    );
}
})();
