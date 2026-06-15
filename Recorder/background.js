importScripts('extensionConsole.js', 'tabUrls.js', 'trajectoryStore.js', 'trajectoryReplay.js');
bsrConsole.installHooks('background');

const DEFAULT_STATE = {
  recording: false,
  replaying: false,
  trajectory: [],
  sessionStartedAt: null,
  sessionStoppedAt: null,
  startPageUrl: null
};

let replayCancelRequested = false;

function getState() {
  return new Promise((resolve) => {
    chrome.storage.local.get(DEFAULT_STATE, resolve);
  });
}

function setState(partial) {
  return new Promise((resolve) => {
    chrome.storage.local.set(partial, resolve);
  });
}

async function appendEvent(event) {
  const state = await getState();
  if (!state.recording || state.replaying) return;

  const trajectory = [...(state.trajectory || []), event];
  await setState({ trajectory });
}

function inferSearchInputEvent(url, title, timestamp) {
  try {
    const parsed = new URL(url);
    let query = null;

    if (parsed.hostname.includes('google.') && parsed.pathname === '/search') {
      query = parsed.searchParams.get('q');
    } else if (parsed.hostname.includes('bing.com') && parsed.pathname === '/search') {
      query = parsed.searchParams.get('q');
    } else if (/search\.yahoo\.com$/i.test(parsed.hostname)) {
      query = parsed.searchParams.get('p');
    } else if (/duckduckgo\.com$/i.test(parsed.hostname)) {
      query = parsed.searchParams.get('q');
    } else if (parsed.searchParams.has('q')) {
      query = parsed.searchParams.get('q');
    } else if (parsed.searchParams.has('search')) {
      query = parsed.searchParams.get('search');
    }

    if (!query) return null;

    const homeUrl = getSearchHomeUrl(url);

    return {
      type: 'input',
      timestamp: timestamp - 1,
      url: homeUrl,
      title,
      selector: 'textarea[name="q"], input[name="q"], input[type="search"]',
      tag: 'textarea',
      text: 'Search',
      value: query,
      inferred: true,
      source: 'navigation-query'
    };
  } catch {
    return null;
  }
}

function hasRecentAction(trajectory, types) {
  return trajectory.slice(-5).some((event) => types.includes(event.type));
}

async function appendNavigationEvent(event) {
  const state = await getState();
  if (!state.recording || state.replaying) return;

  let trajectory = [...(state.trajectory || [])];
  const inferred = inferSearchInputEvent(event.url, event.title, event.timestamp);

  if (inferred) {
    const last = trajectory[trajectory.length - 1];
    const alreadyRecorded = last &&
      (last.type === 'input' || last.type === 'change') &&
      last.value === inferred.value;
    const alreadyInferred = last?.inferred && last.value === inferred.value;

    if (!alreadyRecorded && !alreadyInferred) {
      trajectory.push(inferred);
    }

    if (!hasRecentAction(trajectory, ['submit', 'click'])) {
      trajectory.push({
        type: 'submit',
        action: 'enter',
        timestamp: event.timestamp - 0.5,
        url: inferred.url,
        title: event.title,
        selector: inferred.selector,
        tag: inferred.tag,
        text: 'Search',
        value: inferred.value,
        inferred: true,
        source: 'navigation-submit'
      });
    }
  }

  trajectory.push(event);
  await setState({ trajectory });
}

async function updateBadge(recording) {
  if (recording) {
    await chrome.action.setBadgeText({ text: 'REC' });
    await chrome.action.setBadgeBackgroundColor({ color: '#d93025' });
  } else {
    await chrome.action.setBadgeText({ text: '' });
  }
}

async function broadcastRecordingState(recording) {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (!tab.id || !tab.url || tab.url.startsWith('chrome')) continue;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'RECORDING_STATE', recording });
    } catch {
      // Tab may not have content script yet
    }
  }
}

async function broadcastReplayState(replaying) {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (!tab.id || !tab.url || tab.url.startsWith('chrome')) continue;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'REPLAY_STATE', replaying });
    } catch {
      // Tab may not have content script yet
    }
  }
}

function notifyRecording(title, message) {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon48.png'),
    title,
    message
  }).catch(() => {});
}

function notifyRecordingStarted() {
  notifyRecording(
    'Browser Skill Recorder',
    'Recording started. Interact with the page — this panel stays open.'
  );
}

function notifyRecordingStopped() {
  notifyRecording('Browser Skill Recorder', 'Recording stopped.');
}

async function setRecordingActive(active, notify) {
  await updateBadge(active);
  await broadcastRecordingState(active);
  if (notify) {
    if (active) notifyRecordingStarted();
    else notifyRecordingStopped();
  }
}

let sidePanelSetupDone = false;

function setupSidePanel() {
  if (sidePanelSetupDone) return;
  sidePanelSetupDone = true;

  try {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    chrome.sidePanel.setOptions({ path: 'popup.html', enabled: true });
  } catch (error) {
    bsrConsole.error('background/sidePanel', error.message, error.stack);
  }
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const startedAt = Date.now();

    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      clearInterval(poller);
      resolve();
    };

    const fail = (message) => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      clearInterval(poller);
      reject(new Error(message));
    };

    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        finish();
      }
    };

    const timer = setTimeout(() => fail('Timed out waiting for tab to finish loading'), timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);

    const poller = setInterval(async () => {
      if (Date.now() - startedAt >= timeoutMs) return;
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === 'complete') finish();
      } catch {
        fail('Tab was closed before loading completed');
      }
    }, 100);

    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) {
        fail(chrome.runtime.lastError.message);
        return;
      }
      if (tab.status === 'complete') {
        setTimeout(finish, 200);
      }
    });
  });
}

function isDynamicPage(url) {
  if (!url) return false;
  return /google\.[^/]+\/search|bing\.com\/search|duckduckgo\.com\/\?/.test(url);
}

const CONTENT_SCRIPT_UNAVAILABLE =
  'Content script is not available in this tab. The page may still be loading, the URL may be unsupported, or content.js was not injected.';

const CONTENT_SCRIPT_FILES = ['extensionConsole.js', 'trajectoryReplay.js', 'content.js'];

function isDomDependentStep(step) {
  if (!step?.type) return false;
  return (
    step.type === 'click' ||
    step.type === 'dblclick' ||
    step.type === 'submit' ||
    step.type === 'press' ||
    step.type === 'wait_for' ||
    step.type === 'extract' ||
    isFillLike(step)
  );
}

async function pingContentScript(tabId) {
  return chrome.tabs.sendMessage(tabId, { type: 'PING_CONTENT_SCRIPT' });
}

async function waitForContentScriptPing(tabId, attempts = 15, delayMs = 300) {
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await pingContentScript(tabId);
      if (response?.ok) return response;
    } catch (error) {
      if (!error?.message?.includes('Receiving end does not exist')) {
        throw error;
      }
    }
    await sleep(delayMs);
  }
  return null;
}

async function injectContentScripts(tabId) {
  for (const file of CONTENT_SCRIPT_FILES) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [file]
    });
  }
}

async function ensureContentScript(tabId) {
  const tab = await chrome.tabs.get(tabId);

  if (!tab?.url || !isHttpUrl(tab.url)) {
    throw new Error(
      `${CONTENT_SCRIPT_UNAVAILABLE} (URL: ${tab?.url || 'unknown'} — content scripts only run on http(s) pages)`
    );
  }

  if (tab.status !== 'complete') {
    await waitForTabComplete(tabId);
  }

  let response = await waitForContentScriptPing(tabId, 5, 200);
  if (response?.ok) return true;

  let injectError = null;
  try {
    await injectContentScripts(tabId);
  } catch (error) {
    injectError = error;
    bsrConsole.warn('background/replay', 'Content script injection retry', error.message);
  }

  response = await waitForContentScriptPing(tabId, 15, 300);
  if (response?.ok) return true;

  const detail = injectError ? ` Injection failed: ${injectError.message}` : '';
  bsrConsole.error('background/replay', CONTENT_SCRIPT_UNAVAILABLE, `tab=${tabId} url=${tab.url}${detail}`);
  throw new Error(`${CONTENT_SCRIPT_UNAVAILABLE}${detail}`);
}

async function sendReplayStep(tabId, payload) {
  await ensureContentScript(tabId);

  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (error) {
    if (error?.message?.includes('Receiving end does not exist')) {
      throw new Error(CONTENT_SCRIPT_UNAVAILABLE);
    }
    throw error;
  }
}

async function navigateStep(tabId, step, nextStep) {
  await chrome.tabs.update(tabId, { url: step.url });
  await waitForTabComplete(tabId);
  let waitMs = 700;
  if (nextStep?.type === 'click' && isDynamicPage(step.url)) {
    waitMs = 2000;
  } else if (isFillLike(nextStep) && (step.url || '').includes('google.')) {
    waitMs = 1500;
  }
  await sleep(waitMs);
  await ensureContentScript(tabId);
}

function navigationUrlReached(tabUrl, expectedUrl) {
  if (!tabUrl || !expectedUrl) return false;
  if (tabUrl === expectedUrl) return true;
  if (isNewTabUrl(tabUrl) && isNewTabUrl(expectedUrl)) return true;
  if (startPagesMatch(tabUrl, expectedUrl)) return true;
  if (urlsMatch(tabUrl, expectedUrl)) return true;

  const query = searchQueryFromUrl(expectedUrl);
  if (query) {
    return (
      tabUrl.includes(`q=${encodeURIComponent(query).replace(/%20/g, '+')}`) ||
      tabUrl.includes(`q=${query}`) ||
      decodeURIComponent(tabUrl).includes(query)
    );
  }

  try {
    const left = new URL(tabUrl);
    const right = new URL(expectedUrl);
    return (
      left.origin === right.origin &&
      left.pathname.replace(/\/$/, '') === right.pathname.replace(/\/$/, '')
    );
  } catch {
    return false;
  }
}

async function findTabWithUrl({
  windowId,
  expectedUrl,
  excludeTabId = null,
  openerTabId = null,
  tabsBefore = null,
  newTabOnly = false
}) {
  const tabs = await chrome.tabs.query(windowId ? { windowId } : {});
  const matches = tabs.filter(
    (tab) =>
      tab.id &&
      tab.url &&
      navigationUrlReached(tab.url, expectedUrl) &&
      tab.id !== excludeTabId
  );

  if (newTabOnly) {
    const newMatches = matches.filter((tab) => {
      if (tabsBefore && !tabsBefore.has(tab.id)) return true;
      return openerTabId && tab.openerTabId === openerTabId;
    });

    if (openerTabId) {
      const openedByReplay = newMatches.find((tab) => tab.openerTabId === openerTabId);
      if (openedByReplay?.id) return openedByReplay.id;
    }

    if (newMatches.length) {
      return newMatches.sort((a, b) => (b.id || 0) - (a.id || 0))[0].id;
    }

    return null;
  }

  if (openerTabId) {
    const openedByReplay = matches.find((tab) => tab.openerTabId === openerTabId);
    if (openedByReplay?.id) return openedByReplay.id;
  }

  const differentTab = matches.find((tab) => tab.id !== openerTabId);
  if (differentTab?.id) return differentTab.id;

  return matches[0]?.id ?? null;
}

function waitForTabWithUrl({
  windowId,
  expectedUrl,
  openerTabId,
  tabsBefore = null,
  newTabOnly = false,
  timeoutMs = 15000
}) {
  return new Promise((resolve) => {
    let settled = false;

    const finish = (tabId) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onCreated.removeListener(onCreated);
      resolve(tabId ?? null);
    };

    const isCandidateTab = (tab) => {
      if (windowId && tab.windowId !== windowId) return false;
      if (!newTabOnly) return true;
      if (tabsBefore && !tabsBefore.has(tab.id)) return true;
      return openerTabId && tab.openerTabId === openerTabId;
    };

    const onUpdated = (tabId, changeInfo, tab) => {
      if (!isCandidateTab(tab)) return;
      const url = changeInfo.url || tab.url;
      if (url && navigationUrlReached(url, expectedUrl)) {
        finish(tabId);
      }
    };

    const onCreated = (tab) => {
      if (!isCandidateTab(tab)) return;
      if (tab.url && (!expectedUrl || navigationUrlReached(tab.url, expectedUrl))) {
        finish(tab.id);
      }
    };

    const timer = setTimeout(() => finish(null), timeoutMs);

    findTabWithUrl({
      windowId,
      expectedUrl,
      openerTabId,
      tabsBefore,
      newTabOnly
    }).then((existing) => {
      if (existing) finish(existing);
    });

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onCreated.addListener(onCreated);
  });
}

async function snapshotTabIds(windowId) {
  const tabs = await chrome.tabs.query(windowId ? { windowId } : {});
  return new Set(tabs.map((tab) => tab.id).filter(Boolean));
}

async function adoptTabForExpectedUrl(replayTabId, expectedUrl, options = {}) {
  const { preferNewTab = false, timeoutMs = 15000, tabsBefore = null } = options;
  const opener = await chrome.tabs.get(replayTabId);

  if (!preferNewTab && navigationUrlReached(opener.url, expectedUrl)) {
    return replayTabId;
  }

  if (preferNewTab) {
    const existing = await findTabWithUrl({
      windowId: opener.windowId,
      expectedUrl,
      openerTabId: replayTabId,
      tabsBefore,
      newTabOnly: true
    });
    if (existing) return existing;

    return waitForTabWithUrl({
      windowId: opener.windowId,
      expectedUrl,
      openerTabId: replayTabId,
      tabsBefore,
      newTabOnly: true,
      timeoutMs
    });
  }

  const existing = await findTabWithUrl({
    windowId: opener.windowId,
    expectedUrl,
    openerTabId: null,
    newTabOnly: false
  });
  if (existing) return existing;

  const waited = await waitForTabWithUrl({
    windowId: opener.windowId,
    expectedUrl,
    openerTabId: replayTabId,
    newTabOnly: false,
    timeoutMs: Math.min(timeoutMs, 5000)
  });
  return waited || replayTabId;
}

async function openReplayTab(replayTabId, url) {
  const opener = await chrome.tabs.get(replayTabId);
  const tab = await chrome.tabs.create({
    url,
    openerTabId: replayTabId,
    active: true,
    windowId: opener.windowId
  });
  await waitForTabComplete(tab.id);
  return tab.id;
}

function shouldPreferNewTab(step, response, nextStep) {
  if (response?.opensNewTab || step?.opensNewTab) return true;
  if (!nextStep?.url) return false;
  if (step?.linkHref && !urlsMatch(step.linkHref, nextStep.url)) return true;
  return !!(step?.url && !urlsMatch(step.url, nextStep.url));
}

function newTabTargetUrl(step, response, nextStep) {
  return step?.linkHref || response?.linkHref || nextStep?.url || null;
}

function isExplicitNewTabClick(step, response) {
  return !!(response?.opensNewTab || step?.opensNewTab);
}

async function activateReplayTab(tabId) {
  await chrome.tabs.update(tabId, { active: true });
  await waitForTabComplete(tabId);
  return tabId;
}

async function findNewestFreshTab(replayTabId, tabsBefore, windowId, expectedUrl = null) {
  if (!tabsBefore?.size) return null;

  const tabs = await chrome.tabs.query({ windowId });
  const fresh = tabs.filter((tab) => tab.id && !tabsBefore.has(tab.id));
  if (!fresh.length) return null;

  if (expectedUrl) {
    const urlMatches = fresh.filter((tab) => tab.url && navigationUrlReached(tab.url, expectedUrl));
    if (urlMatches.length) {
      return urlMatches.sort((a, b) => (b.id || 0) - (a.id || 0))[0].id;
    }
  }

  const byOpener = fresh.find((tab) => tab.openerTabId === replayTabId);
  if (byOpener?.id) return byOpener.id;

  return fresh.sort((a, b) => (b.id || 0) - (a.id || 0))[0].id ?? null;
}

async function ensureTabReachedUrl(tabId, nextStep) {
  const tab = await chrome.tabs.get(tabId);
  if (nextStep?.url && !navigationUrlReached(tab.url, nextStep.url)) {
    await navigateStep(tabId, nextStep, null);
  }
  return tabId;
}

async function absorbNewTabAfterClick(replayTabId, step, response, nextStep, tabsBefore) {
  const opener = await chrome.tabs.get(replayTabId);
  const expectedUrl = nextStep?.url || step?.linkHref || response?.linkHref || null;

  const freshTab = await findNewestFreshTab(replayTabId, tabsBefore, opener.windowId, expectedUrl);
  if (freshTab && freshTab !== replayTabId) {
    return activateReplayTab(freshTab);
  }

  const wantsNewTab =
    isExplicitNewTabClick(step, response) ||
    shouldPreferNewTab(step, response, nextStep);

  if (!wantsNewTab) return replayTabId;

  const targetUrl = newTabTargetUrl(step, response, nextStep);
  if (!targetUrl) return replayTabId;

  if (isExplicitNewTabClick(step, response)) {
    const newTabId = await openReplayTab(replayTabId, targetUrl);
    return nextStep?.url
      ? ensureTabReachedUrl(newTabId, nextStep)
      : activateReplayTab(newTabId);
  }

  const adopted = await adoptTabForExpectedUrl(replayTabId, expectedUrl || targetUrl, {
    preferNewTab: true,
    timeoutMs: 600,
    tabsBefore
  });
  if (adopted && adopted !== replayTabId) {
    return activateReplayTab(adopted);
  }

  const newTabId = await openReplayTab(replayTabId, targetUrl);
  return nextStep?.url
    ? ensureTabReachedUrl(newTabId, nextStep)
    : activateReplayTab(newTabId);
}

async function reconcileReplayTabForStep(replayTabId, step) {
  if (step?.tabId && step.tabId !== replayTabId) {
    try {
      const recorded = await chrome.tabs.get(step.tabId);
      if (!step?.url || navigationUrlReached(recorded.url, step.url)) {
        return activateReplayTab(step.tabId);
      }
    } catch {
      // Recorded tab no longer exists
    }
  }

  if (!step?.url || !isHttpUrl(step.url)) return replayTabId;

  let current;
  try {
    current = await chrome.tabs.get(replayTabId);
  } catch {
    return replayTabId;
  }

  if (navigationUrlReached(current.url, step.url)) return replayTabId;

  const tabs = await chrome.tabs.query({ windowId: current.windowId });
  const matches = tabs
    .filter((tab) => tab.id && tab.url && navigationUrlReached(tab.url, step.url))
    .sort((a, b) => (b.id || 0) - (a.id || 0));

  const candidate = matches.find((tab) => tab.id !== replayTabId) || matches[0];
  if (candidate?.id && candidate.id !== replayTabId) {
    return activateReplayTab(candidate.id);
  }

  return replayTabId;
}

function isReplayableUrl(url) {
  return isSupportedTabUrl(url);
}

async function rememberWebTab(tabId) {
  if (!tabId) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (isReplayableUrl(tab.url)) {
      await chrome.storage.local.set({ lastWebTabId: tabId });
    }
  } catch {
    // Tab closed or unavailable
  }
}

async function getTabById(tabId) {
  if (!tabId) return null;
  try {
    const tab = await chrome.tabs.get(tabId);
    return isReplayableUrl(tab.url) ? tab : null;
  } catch {
    return null;
  }
}

async function getFocusedWebTab(preferredTabId, windowId) {
  const preferred = await getTabById(preferredTabId);
  if (preferred) return preferred;

  if (windowId) {
    const [activeInWindow] = await chrome.tabs.query({ active: true, windowId });
    if (activeInWindow?.id && isReplayableUrl(activeInWindow.url)) {
      return activeInWindow;
    }
  }

  const { focusedWebTabId } = await chrome.storage.local.get({ focusedWebTabId: null });
  const fromActivation = await getTabById(focusedWebTabId);
  if (fromActivation) return fromActivation;

  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (activeTab?.id && isReplayableUrl(activeTab.url)) {
    return activeTab;
  }

  return null;
}

async function resolveReplayTab(preferredTabId, windowId) {
  const tab = await getFocusedWebTab(preferredTabId, windowId);
  if (!tab?.id) {
    throw new Error(
      'No focused tab found. Open an http(s) page or chrome://newtab/, keep it highlighted, then try again.'
    );
  }

  await rememberWebTab(tab.id);
  return chrome.tabs.get(tab.id);
}

function resolveStartPageUrl(trajectoryData) {
  if (trajectoryData?.startPageUrl) return trajectoryData.startPageUrl;
  if (typeof trajectoryData === 'object' && !Array.isArray(trajectoryData)) {
    return trajectoryData.startPageUrl || null;
  }
  return null;
}

function inferStartPageUrlFromSteps(steps) {
  const events = normalizeSteps(steps);

  for (const event of events) {
    if (event?.source === 'recording-start' && event?.url) return event.url;
  }

  for (const event of events) {
    if (event?.url && isNewTabUrl(event.url)) return event.url;
  }

  for (const event of events) {
    if (event?.url) return event.url;
  }

  return null;
}

function assertStartPageMatch(tabUrl, startPageUrl) {
  if (!startPageUrl) {
    throw new Error(
      'Trajectory has no start page URL. Re-record the trajectory or include startPageUrl in the export.'
    );
  }

  if (!isSupportedTabUrl(tabUrl)) {
    throw new Error('Current tab is not a supported page (http(s) or chrome://newtab/).');
  }

  if (!startPagesMatch(tabUrl, startPageUrl)) {
    throw new Error(
      `Current page does not match the recorded start page.\nCurrent: ${tabUrl}\nRequired: ${startPageUrl}`
    );
  }
}

function findNextHttpUrl(steps, fromIndex = 0) {
  for (let i = fromIndex; i < steps.length; i++) {
    const step = steps[i];
    if (step.type === 'navigation' && step.url && isHttpUrl(step.url)) {
      return step.url;
    }
    if (step.url && isHttpUrl(step.url)) {
      return step.url;
    }
  }
  return null;
}

async function ensureHttpTabForReplayStep(replayTabId, step, compiledSteps, stepIndex) {
  let tab;
  try {
    tab = await chrome.tabs.get(replayTabId);
  } catch {
    return replayTabId;
  }

  if (!isNewTabUrl(tab.url)) return replayTabId;

  const targetUrl =
    (step.url && isHttpUrl(step.url) ? step.url : null) ||
    findNextHttpUrl(compiledSteps, stepIndex);

  if (!targetUrl) {
    throw new Error(
      'Replay is on New Tab, but the trajectory never navigates to an http(s) page. ' +
        'From New Tab, open a website first (address bar or link), then record.'
    );
  }

  if (!navigationUrlReached(tab.url, targetUrl)) {
    await chrome.tabs.update(replayTabId, { url: targetUrl });
    await waitForTabComplete(replayTabId);
    await ensureContentScript(replayTabId);
  }

  return replayTabId;
}

async function interruptibleSleep(ms) {
  if (ms <= 0 || replayCancelRequested) return;

  const chunkMs = 100;
  let remaining = ms;

  while (remaining > 0 && !replayCancelRequested) {
    await sleep(Math.min(chunkMs, remaining));
    remaining -= chunkMs;
  }
}

async function replayTrajectorySteps(steps, tabId, name, startPageUrl) {
  const rawSteps = normalizeSteps(steps);
  const compiledSteps = compileReplaySteps(rawSteps);
  if (!compiledSteps.length) {
    throw new Error('Trajectory has no replay steps');
  }

  const stepMeta = {
    stepCount: compiledSteps.length,
    rawStepCount: rawSteps.length
  };

  replayCancelRequested = false;
  await setState({ replaying: true, recording: false });
  await updateBadge(false);
  await broadcastRecordingState(false);
  await broadcastReplayState(true);

  let replayTabId = tabId;
  await waitForTabComplete(replayTabId);

  const results = [];

  try {
    for (let i = 0; i < compiledSteps.length; i++) {
      if (replayCancelRequested) {
        return {
          ok: false,
          cancelled: true,
          error: 'Replay stopped by user',
          results,
          name: name || 'Trajectory',
          ...stepMeta
        };
      }

      const step = compiledSteps[i];
      const prev = compiledSteps[i - 1];
      const nextStep = compiledSteps[i + 1];

      if (isDomDependentStep(step)) {
        replayTabId = await ensureHttpTabForReplayStep(replayTabId, step, compiledSteps, i);
      }

      if (isDomDependentStep(step) || step.type === 'navigation') {
        replayTabId = await reconcileReplayTabForStep(replayTabId, step);
      }

      if (i > 0) {
        await interruptibleSleep(stepDelayMs(prev, step));
        if (replayCancelRequested) {
          return {
            ok: false,
            cancelled: true,
            error: 'Replay stopped by user',
            results,
            name: name || 'Trajectory',
            ...stepMeta
          };
        }
      }

      if (step.type === 'navigation' && step.url) {
        const currentTab = await chrome.tabs.get(replayTabId);
        if (navigationUrlReached(currentTab.url, step.url)) {
          results.push({
            index: i,
            result: { ok: true, type: 'navigation', url: step.url, skipped: true, reason: 'already-at-url' }
          });
          continue;
        }

        await navigateStep(replayTabId, step, nextStep);
        results.push({ index: i, result: { ok: true, type: 'navigation', url: step.url } });
        continue;
      }

      if (step.type === 'dblclick') {
        await ensureContentScript(replayTabId);

        let response = null;
        try {
          response = await sendReplayStep(replayTabId, {
            type: 'REPLAY_STEP',
            step,
            nextStep,
            dynamicPage: isDynamicPage(step.url),
            index: i,
            total: compiledSteps.length
          });
        } catch (error) {
          response = { ok: false, error: error.message };
        }

        if (!response?.ok) {
          results.push({ index: i, result: response });
          throw new Error(`Step ${i + 1} (dblclick) failed: ${response?.error || 'unknown error'}`);
        }

        results.push({ index: i, result: response });
        continue;
      }

      if (isDomDependentStep(step)) {
        await ensureContentScript(replayTabId);
      }

      if (step.type === 'click') {
        let response = null;
        const openerTab = await chrome.tabs.get(replayTabId);
        const tabsBefore = await snapshotTabIds(openerTab.windowId);

        try {
          response = await sendReplayStep(replayTabId, {
            type: 'REPLAY_STEP',
            step,
            nextStep,
            dynamicPage: isDynamicPage(step.url),
            index: i,
            total: compiledSteps.length
          });
        } catch (error) {
          response = { ok: false, error: error.message };
        }

        if (!response?.ok && nextStep?.type === 'navigation' && nextStep.url) {
          const preferNewTab = shouldPreferNewTab(step, { opensNewTab: step.opensNewTab, linkHref: step.linkHref }, nextStep);
          const fallbackUrl = newTabTargetUrl(step, { linkHref: step.linkHref }, nextStep);
          if (preferNewTab && fallbackUrl) {
            replayTabId = await openReplayTab(replayTabId, fallbackUrl);
            await ensureContentScript(replayTabId);
          } else {
            const adopted = await adoptTabForExpectedUrl(replayTabId, nextStep.url, {
              preferNewTab: true,
              timeoutMs: 8000,
              tabsBefore
            });
            if (adopted && adopted !== replayTabId) {
              replayTabId = adopted;
            } else {
              await navigateStep(replayTabId, nextStep, compiledSteps[i + 2]);
            }
          }
          results.push({
            index: i,
            result: { ok: true, fallback: 'direct-navigation', url: nextStep.url }
          });
          results.push({
            index: i + 1,
            result: { ok: true, skipped: true, reason: 'covered-by-fallback' }
          });
          i += 1;
          continue;
        }

        if (!response?.ok) {
          results.push({ index: i, result: response });
          throw new Error(`Step ${i + 1} (click) failed: ${response?.error || 'unknown error'}`);
        }

        results.push({ index: i, result: response });

        const previousTabId = replayTabId;
        replayTabId = await absorbNewTabAfterClick(
          replayTabId,
          step,
          response,
          nextStep,
          tabsBefore
        );

        if (replayTabId !== previousTabId) {
          await rememberWebTab(replayTabId);
          if (isHttpUrl((await chrome.tabs.get(replayTabId)).url)) {
            await ensureContentScript(replayTabId);
          }
        }

        if (nextStep?.type === 'navigation' && nextStep.url) {
          const tab = await chrome.tabs.get(replayTabId);
          if (navigationUrlReached(tab.url, nextStep.url)) {
            results.push({
              index: i + 1,
              result: {
                ok: true,
                skipped: true,
                reason: 'navigation-in-new-tab',
                tabId: replayTabId,
                openedNewTab: replayTabId !== previousTabId
              }
            });
            i += 1;
            continue;
          }
        }

        if (
          response.navigates &&
          !response.opensNewTab &&
          !step.opensNewTab &&
          nextStep?.type === 'navigation'
        ) {
          await waitForTabComplete(replayTabId);
          if (isHttpUrl((await chrome.tabs.get(replayTabId)).url)) {
            await ensureContentScript(replayTabId);
          }
        }

        if (nextStep?.type === 'navigation' && nextStep.url) {
          const tab = await chrome.tabs.get(replayTabId);
          if (navigationUrlReached(tab.url, nextStep.url)) {
            results.push({
              index: i + 1,
              result: { ok: true, skipped: true, reason: 'already-at-url' }
            });
            i += 1;
          }
        }

        continue;
      }

      if (step.type === 'submit') {
        let response = null;

        try {
          response = await sendReplayStep(replayTabId, {
            type: 'REPLAY_STEP',
            step,
            nextStep,
            dynamicPage: isDynamicPage(step.url),
            index: i,
            total: compiledSteps.length
          });
        } catch (error) {
          response = { ok: false, error: error.message };
        }

        if (!response?.ok && nextStep?.type === 'navigation' && nextStep.url) {
          await navigateStep(replayTabId, nextStep, compiledSteps[i + 2]);
          results.push({
            index: i,
            result: { ok: true, fallback: 'direct-navigation', url: nextStep.url }
          });
          results.push({
            index: i + 1,
            result: { ok: true, skipped: true, reason: 'covered-by-fallback' }
          });
          i += 1;
          continue;
        }

        if (!response?.ok) {
          results.push({ index: i, result: response });
          throw new Error(`Step ${i + 1} (submit) failed: ${response?.error || 'unknown error'}`);
        }

        results.push({ index: i, result: response });

        if (nextStep?.type === 'navigation' && nextStep.url) {
          await waitForTabComplete(replayTabId);
          await ensureContentScript(replayTabId);
          const tab = await chrome.tabs.get(replayTabId);
          const reached = navigationUrlReached(tab.url, nextStep.url);

          if (!reached) {
            await navigateStep(replayTabId, nextStep, compiledSteps[i + 2]);
          }

          results.push({
            index: i + 1,
            result: { ok: true, type: 'navigation', url: nextStep.url }
          });
          i += 1;
        }

        continue;
      }

      if (isFillLike(step)) {
        let response = null;

        try {
          response = await sendReplayStep(replayTabId, {
            type: 'REPLAY_STEP',
            step: { ...step, type: 'fill' },
            nextStep,
            dynamicPage: isDynamicPage(step.url),
            index: i,
            total: compiledSteps.length
          });
        } catch (error) {
          response = { ok: false, error: error.message };
        }

        if (!response?.ok) {
          results.push({ index: i, result: response });
          throw new Error(`Step ${i + 1} (fill) failed: ${response?.error || 'unknown error'}`);
        }

        results.push({ index: i, result: response });
        continue;
      }

      try {
        const response = await sendReplayStep(replayTabId, {
          type: 'REPLAY_STEP',
          step,
          nextStep,
          dynamicPage: isDynamicPage(step.url),
          index: i,
          total: compiledSteps.length
        });

        if (!response?.ok) {
          throw new Error(response?.error || 'Replay step failed');
        }

        results.push({ index: i, result: response });
      } catch (error) {
        results.push({ index: i, result: { ok: false, error: error.message } });
        throw new Error(`Step ${i + 1} (${step.type}) failed: ${error.message}`);
      }
    }

    const finalTab = await chrome.tabs.get(replayTabId);
    return {
      ok: true,
      results,
      name: name || 'Trajectory',
      tabId: replayTabId,
      tabUrl: finalTab.url,
      ...stepMeta
    };
  } finally {
    replayCancelRequested = false;
    await setState({ replaying: false });
    await broadcastReplayState(false);
    try {
      await sendReplayStep(replayTabId, { type: 'REPLAY_DONE' });
    } catch {
      // Tab may have navigated away
    }
  }
}

async function replaySavedTrajectory(trajectoryId, tabId) {
  const saved = await getTrajectoryById(trajectoryId);
  if (!saved) {
    throw new Error('Saved trajectory not found');
  }

  const steps = normalizeSteps(saved);
  return replayTrajectorySteps(steps, tabId, saved.name, saved.startPageUrl);
}

function downloadJsonl(record) {
  const blob = new Blob([record.jsonl], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const filename = `trajectories/trajectory-${record.id}.jsonl`;

  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url, filename, saveAs: false }, (downloadId) => {
      URL.revokeObjectURL(url);
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(downloadId);
    });
  });
}

async function buildCurrentRecord(name) {
  const state = await getState();
  const rawTrajectory = state.trajectory || [];
  const record = {
    id: String(Date.now()),
    name: name || `Trajectory ${new Date().toLocaleString()}`,
    savedAt: Date.now(),
    sessionStartedAt: state.sessionStartedAt,
    sessionStoppedAt: state.sessionStoppedAt,
    startPageUrl: state.startPageUrl || null,
    rawTrajectory
  };
  record.jsonl = trajectoryToJsonl(record);
  return record;
}

chrome.runtime.onInstalled.addListener(() => {
  setState(DEFAULT_STATE);
  setupSidePanel();
});

chrome.runtime.onStartup.addListener(setupSidePanel);
setupSidePanel();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === 'RECORDER_EVENT') {
      await rememberWebTab(sender.tab?.id);
      await appendEvent({
        ...message.event,
        tabId: sender.tab?.id ?? message.event?.tabId ?? null
      });
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'START_RECORDING') {
      const state = await getState();
      if (state.replaying) {
        sendResponse({ ok: false, error: 'Stop replay before recording' });
        return;
      }
      const hostTab = await getFocusedWebTab(message.tabId, message.windowId);
      await rememberWebTab(hostTab?.id);
      const startPageUrl = hostTab?.url || null;
      await setState({
        recording: true,
        trajectory: [],
        sessionStartedAt: Date.now(),
        sessionStoppedAt: null,
        startPageUrl
      });

      if (hostTab && isNewTabUrl(hostTab.url)) {
        await appendEvent({
          type: 'navigation',
          timestamp: Date.now(),
          url: hostTab.url,
          title: hostTab.title || 'New Tab',
          status: 'complete',
          source: 'recording-start',
          tabId: hostTab.id
        });
      }

      await setRecordingActive(true, true);
      sendResponse({
        ok: true,
        recording: true,
        startPageUrl,
        warning: !startPageUrl
          ? 'No supported tab active — open an http(s) page or New Tab before recording.'
          : isNewTabUrl(startPageUrl)
            ? 'Recording from New Tab: interactions on the New Tab page itself are not captured. Navigate to a website first, then continue.'
            : null
      });
      return;
    }

    if (message.type === 'STOP_RECORDING') {
      await setState({
        recording: false,
        sessionStoppedAt: Date.now()
      });
      await setRecordingActive(false, true);
      sendResponse({ ok: true, recording: false });
      return;
    }

    if (message.type === 'CLEAR_TRAJECTORY') {
      await setState({
        recording: false,
        trajectory: [],
        sessionStartedAt: null,
        sessionStoppedAt: null,
        startPageUrl: null
      });
      await setRecordingActive(false, false);
      sendResponse({ ok: true, recording: false });
      return;
    }

    if (message.type === 'STOP_REPLAY') {
      if (!(await getState()).replaying) {
        sendResponse({ ok: false, error: 'No replay in progress' });
        return;
      }
      replayCancelRequested = true;
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'GET_REPLAY_STEP_COUNT') {
      const steps = normalizeSteps(message.payload || message.steps || message);
      sendResponse({
        ok: true,
        stepCount: getReplayStepCount(steps),
        rawStepCount: steps.length
      });
      return;
    }

    if (message.type === 'GET_TARGET_TAB') {
      const tab = await getFocusedWebTab(message.tabId, message.windowId);
      sendResponse({
        ok: true,
        tab: tab
          ? { id: tab.id, url: tab.url, title: tab.title || '' }
          : null
      });
      return;
    }

    if (message.type === 'SAVE_TRAJECTORY') {
      const record = await buildCurrentRecord(message.name);
      if (!record.rawTrajectory.length) {
        sendResponse({ ok: false, error: 'Nothing to save — record a trajectory first' });
        return;
      }
      await saveTrajectoryRecord(record);
      try {
        await downloadJsonl(record);
      } catch (error) {
        sendResponse({ ok: true, record, warning: `Saved to database, download failed: ${error.message}` });
        return;
      }
      sendResponse({ ok: true, record });
      return;
    }

    if (message.type === 'LIST_SAVED_TRAJECTORIES') {
      const list = await getSavedTrajectories();
      sendResponse({
        ok: true,
        trajectories: list.map(({ id, name, savedAt, sessionStartedAt, sessionStoppedAt, startPageUrl, rawTrajectory, cleanTrajectory }) => ({
          id,
          name,
          savedAt,
          sessionStartedAt,
          sessionStoppedAt,
          startPageUrl: startPageUrl || null,
          stepCount: getReplayStepCount(rawTrajectory || cleanTrajectory || []),
          rawStepCount: (rawTrajectory || cleanTrajectory || []).length
        }))
      });
      return;
    }

    if (message.type === 'DELETE_SAVED_TRAJECTORY') {
      await deleteTrajectoryById(message.id);
      sendResponse({ ok: true });
      return;
    }

    if (message.type === 'REPLAY_TRAJECTORY') {
      try {
        const saved = await getTrajectoryById(message.id);
        if (!saved) {
          sendResponse({ ok: false, error: 'Saved trajectory not found' });
          return;
        }
        const tab = await resolveReplayTab(message.tabId, message.windowId);
        const startPageUrl = saved.startPageUrl || inferStartPageUrlFromSteps(saved);
        assertStartPageMatch(tab.url, startPageUrl);
        const result = await replaySavedTrajectory(message.id, tab.id);
        sendResponse({ ...result, tabId: tab.id, tabUrl: tab.url });
      } catch (error) {
        bsrConsole.error('background/replay', error.message, error.stack);
        sendResponse({ ok: false, error: error.message });
      }
      return;
    }

    if (message.type === 'REPLAY_TRAJECTORY_STEPS') {
      try {
        const payload = message.payload || message.steps || message;
        const steps = normalizeSteps(payload);
        const startPageUrl =
          resolveStartPageUrl(payload) || inferStartPageUrlFromSteps(steps);
        const tab = await resolveReplayTab(message.tabId, message.windowId);
        assertStartPageMatch(tab.url, startPageUrl);
        const result = await replayTrajectorySteps(
          steps,
          tab.id,
          message.name || 'Exported trajectory',
          startPageUrl
        );
        sendResponse({ ...result, tabId: tab.id, tabUrl: tab.url });
      } catch (error) {
        bsrConsole.error('background/replay', error.message, error.stack);
        sendResponse({ ok: false, error: error.message });
      }
      return;
    }

    sendResponse({ ok: false });
  })().catch((error) => {
    bsrConsole.error('background', error.message, error.stack);
    sendResponse({ ok: false, error: error.message });
  });

  return true;
});

getState().then((state) => {
  updateBadge(!!state.recording);
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  rememberWebTab(tabId);
  getTabById(tabId).then((tab) => {
    if (tab) {
      chrome.storage.local.set({ focusedWebTabId: tabId });
    }
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.url) return;

  appendNavigationEvent({
    type: 'navigation',
    timestamp: Date.now(),
    url: tab.url,
    title: tab.title || '',
    status: 'complete',
    tabId
  });

  getState().then((state) => {
    if (state.recording && tab.id) {
      chrome.tabs.sendMessage(tabId, { type: 'RECORDING_STATE', recording: true }).catch(() => {});
    }
  });
});
