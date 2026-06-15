const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const exportBtn = document.getElementById('exportBtn');
const saveBtn = document.getElementById('saveBtn');
const clearBtn = document.getElementById('clearBtn');
const statusEl = document.getElementById('status');
const outputEl = document.getElementById('output');
const recordingBanner = document.getElementById('recordingBanner');
const savedSelect = document.getElementById('savedSelect');
const replayBtn = document.getElementById('replayBtn');
const stopReplayBtn = document.getElementById('stopReplayBtn');
const deleteSavedBtn = document.getElementById('deleteSavedBtn');
const savedEmpty = document.getElementById('savedEmpty');
const replayExportedBtn = document.getElementById('replayExportedBtn');
const extensionConsoleEl = document.getElementById('extensionConsole');
const clearConsoleBtn = document.getElementById('clearConsoleBtn');
const consoleBadge = document.getElementById('consoleBadge');
const targetTabEl = document.getElementById('targetTab');

let targetTabTimer = null;
let extensionReloaded = false;

bsrConsole.installHooks('popup');

function stopPanelPolling() {
  if (targetTabTimer) {
    clearInterval(targetTabTimer);
    targetTabTimer = null;
  }
}

function showExtensionReloadedNotice() {
  if (extensionReloaded) return;
  extensionReloaded = true;
  stopPanelPolling();
  targetTabEl.textContent = 'Extension reloaded — close and reopen the side panel.';
  targetTabEl.classList.add('empty');
  statusEl.textContent = 'Extension reloaded — close and reopen the side panel.';
  startBtn.disabled = true;
  replayBtn.disabled = true;
  replayExportedBtn.disabled = true;
}

function ensureExtensionContext() {
  if (typeof isExtensionContextValid === 'function' && !isExtensionContextValid()) {
    showExtensionReloadedNotice();
    return false;
  }
  return true;
}

function formatTargetTabLabel(tab) {
  if (!tab?.url) {
    return 'Target tab: none — open an http(s) page or New Tab first';
  }

  const host = formatTabLabel(tab.url);
  const title = tab.title ? ` — ${tab.title}` : '';
  return `Target tab: ${host}${title}`;
}

async function getPanelWindowId() {
  const win = await chrome.windows.getCurrent();
  return win?.id ?? null;
}

async function getFocusedWebTab() {
  const windowId = await getPanelWindowId();

  if (windowId) {
    const [activeInWindow] = await chrome.tabs.query({ active: true, windowId });
    if (activeInWindow?.id && isSupportedTabUrl(activeInWindow.url)) {
      return activeInWindow;
    }
  }

  const res = await sendMessage({
    type: 'GET_TARGET_TAB',
    windowId
  });
  if (res?.tab?.id) {
    return res.tab;
  }

  return null;
}

async function refreshTargetTabDisplay() {
  if (!ensureExtensionContext()) return null;

  try {
    const tab = await getFocusedWebTab();
    const label = formatTargetTabLabel(tab);
    targetTabEl.textContent = label;
    targetTabEl.classList.toggle('empty', !tab?.url || !isSupportedTabUrl(tab.url));
    return tab;
  } catch (error) {
    if (typeof isContextInvalidatedError === 'function' && isContextInvalidatedError(error)) {
      showExtensionReloadedNotice();
      return null;
    }
    throw error;
  }
}

async function requireFocusedWebTab(actionLabel) {
  const tab = await refreshTargetTabDisplay();
  if (tab?.id && isSupportedTabUrl(tab.url)) {
    return tab;
  }

  throw new Error(
    `No focused tab. Open an http(s) page or New Tab to ${actionLabel}, then try again.`
  );
}

function renderExtensionConsole() {
  if (!ensureExtensionContext()) return;

  bsrConsole.getLogs().then((logs) => {
    extensionConsoleEl.value = bsrConsole.formatLogsForDisplay(logs);
    extensionConsoleEl.scrollTop = extensionConsoleEl.scrollHeight;

    const errorCount = logs.filter((entry) => entry.level === 'error').length;
    const warnCount = logs.filter((entry) => entry.level === 'warn').length;

    if (errorCount) {
      consoleBadge.textContent = `${errorCount} error${errorCount > 1 ? 's' : ''}`;
      consoleBadge.className = 'console-badge';
    } else if (warnCount) {
      consoleBadge.textContent = `${warnCount} warning${warnCount > 1 ? 's' : ''}`;
      consoleBadge.className = 'console-badge';
    } else {
      consoleBadge.textContent = 'No errors';
      consoleBadge.className = 'console-badge ok';
    }
  });
}

function logPopupError(action, error) {
  bsrConsole.error('popup', `${action}: ${error?.message || error}`, error?.stack);
  renderExtensionConsole();
}

clearConsoleBtn.addEventListener('click', () => {
  bsrConsole.clear();
  renderExtensionConsole();
});

function parseExportedPayload(text) {
  const payload = JSON.parse(text);
  if (Array.isArray(payload)) {
    return { rawTrajectory: payload, startPageUrl: null };
  }
  if (payload.rawTrajectory) {
    return {
      rawTrajectory: payload.rawTrajectory,
      startPageUrl: payload.startPageUrl || null
    };
  }
  if (payload.trajectory) {
    return {
      rawTrajectory: payload.trajectory,
      startPageUrl: payload.startPageUrl || null
    };
  }
  if (payload.cleanTrajectory) {
    return {
      rawTrajectory: payload.cleanTrajectory,
      startPageUrl: payload.startPageUrl || null
    };
  }
  throw new Error('JSON must include rawTrajectory or trajectory');
}

function sendMessage(payload) {
  if (!ensureExtensionContext()) {
    return Promise.resolve({
      ok: false,
      error: 'Extension context invalidated. Close and reopen the side panel.'
    });
  }

  const message = typeof payload === 'string' ? { type: payload } : payload;
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          const err = chrome.runtime.lastError.message || '';
          if (err.includes('Extension context invalidated')) {
            showExtensionReloadedNotice();
          }
          resolve({ ok: false, error: err });
          return;
        }
        resolve(response);
      });
    } catch (error) {
      if (typeof isContextInvalidatedError === 'function' && isContextInvalidatedError(error)) {
        showExtensionReloadedNotice();
      }
      resolve({ ok: false, error: error?.message || String(error) });
    }
  });
}

async function sendWithHostTab(payload) {
  const windowId = await getPanelWindowId();
  const tab = await requireFocusedWebTab(
    typeof payload === 'string'
      ? payload === 'START_RECORDING'
        ? 'record on'
        : 'use'
      : payload.type === 'REPLAY_TRAJECTORY'
        ? 'replay on'
        : 'use'
  );

  const message = typeof payload === 'string' ? { type: payload } : { ...payload };
  message.tabId = tab.id;
  message.windowId = windowId;
  return sendMessage(message);
}

function updateStatus() {
  if (!ensureExtensionContext()) return;

  chrome.storage.local.get(['recording', 'replaying', 'trajectory'], (data) => {
    if (chrome.runtime.lastError) {
      showExtensionReloadedNotice();
      return;
    }
    const recording = !!data.recording;
    const replaying = !!data.replaying;
    const count = (data.trajectory || []).length;

    if (replaying) {
      statusEl.textContent = 'Status: replaying trajectory…';
      statusEl.classList.remove('recording');
      statusEl.classList.add('replaying');
    } else {
      statusEl.textContent = recording
        ? `Status: recording (${count} events)`
        : `Status: idle (${count} events)`;
      statusEl.classList.toggle('recording', recording);
      statusEl.classList.remove('replaying');
    }

    recordingBanner.classList.toggle('visible', recording);
    startBtn.disabled = replaying;
    replayBtn.disabled = replaying || !savedSelect.value;
    replayExportedBtn.disabled = replaying;
    stopReplayBtn.disabled = !replaying;
  });
}

async function loadSavedTrajectories() {
  const res = await sendMessage('LIST_SAVED_TRAJECTORIES');
  const trajectories = res?.trajectories || [];
  const previous = savedSelect.value;

  savedSelect.innerHTML = '<option value="">— select saved trajectory —</option>';
  for (const item of trajectories) {
    const option = document.createElement('option');
    option.value = item.id;
    option.dataset.stepCount = String(item.stepCount);
    const startHint = item.startPageUrl ? formatTabLabel(item.startPageUrl) : 'no start page';
    option.textContent = `${item.name} (${item.stepCount} replay steps · ${startHint})`;
    savedSelect.appendChild(option);
  }

  if (previous && trajectories.some((item) => item.id === previous)) {
    savedSelect.value = previous;
  }

  savedEmpty.style.display = trajectories.length ? 'none' : 'block';
  replayBtn.disabled = !savedSelect.value;
  deleteSavedBtn.disabled = !savedSelect.value;
}

startBtn.addEventListener('click', async () => {
  try {
    const res = await sendWithHostTab('START_RECORDING');
    updateStatus();
    if (res?.ok) {
      statusEl.textContent = res.warning
        ? `Status: recording — ${res.warning}`
        : 'Status: recording — go interact with the page';
    } else if (res?.error) {
      statusEl.textContent = res.error;
    }
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

stopBtn.addEventListener('click', async () => {
  await sendMessage('STOP_RECORDING');
  updateStatus();
});

clearBtn.addEventListener('click', async () => {
  await sendMessage('CLEAR_TRAJECTORY');
  outputEl.value = '';
  updateStatus();
});

exportBtn.addEventListener('click', async () => {
  const data = await chrome.storage.local.get([
    'trajectory',
    'sessionStartedAt',
    'sessionStoppedAt',
    'startPageUrl',
    'recording'
  ]);

  const rawTrajectory = data.trajectory || [];
  const payload = {
    sessionStartedAt: data.sessionStartedAt || null,
    sessionStoppedAt: data.sessionStoppedAt || null,
    startPageUrl: data.startPageUrl || null,
    recording: !!data.recording,
    rawTrajectory
  };

  const json = JSON.stringify(payload, null, 2);
  outputEl.value = json;

  try {
    await navigator.clipboard.writeText(json);
    statusEl.textContent = 'Exported and copied to clipboard';
    statusEl.classList.remove('recording');
  } catch {
    statusEl.textContent = 'Exported (clipboard copy failed — select text manually)';
  }
});

saveBtn.addEventListener('click', async () => {
  const name = prompt('Trajectory name (optional):', `Trajectory ${new Date().toLocaleString()}`);
  if (name === null) return;

  const res = await sendMessage({ type: 'SAVE_TRAJECTORY', name: name.trim() });
  if (!res?.ok) {
    statusEl.textContent = res?.error || 'Save failed';
    return;
  }

  await loadSavedTrajectories();
  savedSelect.value = res.record.id;
  replayBtn.disabled = false;
  deleteSavedBtn.disabled = false;

  statusEl.textContent = res.warning
    ? `Saved in database. ${res.warning}`
    : `Saved "${res.record.name}" to database and Downloads/trajectories/`;
});

savedSelect.addEventListener('change', () => {
  const hasSelection = !!savedSelect.value;
  replayBtn.disabled = !hasSelection;
  deleteSavedBtn.disabled = !hasSelection;
});

replayBtn.addEventListener('click', async () => {
  const id = savedSelect.value;
  if (!id) return;

  const selectedOption = savedSelect.selectedOptions[0];
  const replaySteps = selectedOption?.dataset?.stepCount;

  statusEl.textContent = replaySteps
    ? `Status: replaying trajectory (${replaySteps} steps)…`
    : 'Status: replaying trajectory…';
  statusEl.classList.add('replaying');
  replayBtn.disabled = true;
  stopReplayBtn.disabled = false;

  try {
    const res = await sendWithHostTab({ type: 'REPLAY_TRAJECTORY', id });
    updateStatus();

    if (res?.ok) {
      statusEl.textContent = `Replay finished on: ${res.tabUrl || 'current tab'} (${res.stepCount ?? '?'} steps)`;
    } else if (res?.cancelled) {
      statusEl.textContent = 'Replay stopped';
    } else {
      statusEl.textContent = res?.error || 'Replay failed';
      logPopupError('Replay saved trajectory', new Error(res?.error || 'Replay failed'));
    }
  } catch (error) {
    statusEl.textContent = error.message;
    logPopupError('Replay saved trajectory', error);
    updateStatus();
  }

  replayBtn.disabled = !savedSelect.value;
});

stopReplayBtn.addEventListener('click', async () => {
  stopReplayBtn.disabled = true;
  await sendMessage('STOP_REPLAY');
  statusEl.textContent = 'Stopping replay…';
});

replayExportedBtn.addEventListener('click', async () => {
  const text = outputEl.value.trim();
  if (!text) {
    statusEl.textContent = 'Paste or export trajectory JSON first';
    return;
  }

  let exported;
  try {
    exported = parseExportedPayload(text);
  } catch (error) {
    statusEl.textContent = `Invalid trajectory JSON: ${error.message}`;
    return;
  }

  statusEl.textContent = 'Status: replaying exported trajectory…';
  statusEl.classList.add('replaying');
  replayExportedBtn.disabled = true;
  stopReplayBtn.disabled = false;

  const countRes = await sendMessage({
    type: 'GET_REPLAY_STEP_COUNT',
    steps: exported.rawTrajectory
  });
  if (countRes?.stepCount) {
    statusEl.textContent = `Status: replaying exported trajectory (${countRes.stepCount} steps)…`;
  }

  try {
    const res = await sendWithHostTab({
      type: 'REPLAY_TRAJECTORY_STEPS',
      payload: exported,
      name: 'Exported trajectory'
    });
    updateStatus();

    if (res?.ok) {
      statusEl.textContent = `Replay finished on: ${res.tabUrl || 'current tab'} (${res.stepCount ?? countRes?.stepCount ?? '?'} steps)`;
    } else if (res?.cancelled) {
      statusEl.textContent = 'Replay stopped';
    } else {
      statusEl.textContent = res?.error || 'Replay failed';
      logPopupError('Replay exported trajectory', new Error(res?.error || 'Replay failed'));
    }
  } catch (error) {
    statusEl.textContent = error.message;
    logPopupError('Replay exported trajectory', error);
    updateStatus();
  }

  replayExportedBtn.disabled = false;
});

deleteSavedBtn.addEventListener('click', async () => {
  const id = savedSelect.value;
  if (!id) return;
  if (!confirm('Delete this saved trajectory?')) return;

  await sendMessage({ type: 'DELETE_SAVED_TRAJECTORY', id });
  await loadSavedTrajectories();
  statusEl.textContent = 'Saved trajectory deleted';
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (!ensureExtensionContext()) return;
  if (area === 'local' && (changes.recording || changes.trajectory || changes.replaying)) {
    updateStatus();
  }
  if (area === 'local' && changes.focusedWebTabId) {
    refreshTargetTabDisplay();
  }
  if (area === 'local' && changes.savedTrajectories) {
    loadSavedTrajectories();
  }
  if (area === 'local' && changes.extensionLogs) {
    renderExtensionConsole();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshTargetTabDisplay();
  }
});

updateStatus();
loadSavedTrajectories();
renderExtensionConsole();
refreshTargetTabDisplay();
targetTabTimer = setInterval(refreshTargetTabDisplay, 1500);
