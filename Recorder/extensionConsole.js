(function initBsrExtensionConsole() {
  if (globalThis.__bsrExtensionConsoleLoaded) return;
  globalThis.__bsrExtensionConsoleLoaded = true;

const LOG_KEY = 'extensionLogs';
const MAX_LOGS = 200;

function isExtensionContextValid() {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

function isContextInvalidatedError(error) {
  const message = String(error?.message || error || '');
  return message.includes('Extension context invalidated');
}

function createLogEntry(level, source, message, detail) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    time: Date.now(),
    level,
    source,
    message: String(message ?? ''),
    detail: detail ? String(detail).slice(0, 3000) : ''
  };
}

function appendLogEntry(entry) {
  if (!isExtensionContextValid()) return;

  try {
    chrome.storage.local.get({ [LOG_KEY]: [] }, (data) => {
      if (chrome.runtime.lastError) return;
      const logs = [...(data[LOG_KEY] || []), entry].slice(-MAX_LOGS);
      chrome.storage.local.set({ [LOG_KEY]: logs });
    });
  } catch {
    // Extension was reloaded — ignore.
  }
}

function formatLogTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString();
}

function formatLogsForDisplay(logs) {
  if (!logs?.length) return 'No extension errors yet.';

  return logs.map((entry) => {
    const head = `[${formatLogTime(entry.time)}] [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`;
    return entry.detail ? `${head}\n  ${entry.detail}` : head;
  }).join('\n\n');
}

const bsrConsole = {
  log(level, source, message, detail) {
    appendLogEntry(createLogEntry(level, source, message, detail));
  },

  error(source, message, detail) {
    this.log('error', source, message, detail);
  },

  warn(source, message, detail) {
    this.log('warn', source, message, detail);
  },

  info(source, message, detail) {
    this.log('info', source, message, detail);
  },

  installHooks(source) {
    const globalObj = typeof globalThis !== 'undefined' ? globalThis : self;

    globalObj.addEventListener('error', (event) => {
      if (isContextInvalidatedError(event.error || event.message)) {
        return;
      }
      const location = event.filename
        ? `${event.filename}:${event.lineno || 0}`
        : '';
      this.error(source, event.message || 'Unknown error', location);
    });

    globalObj.addEventListener('unhandledrejection', (event) => {
      if (isContextInvalidatedError(event.reason)) {
        return;
      }
      const reason = event.reason?.stack || event.reason?.message || event.reason;
      this.error(source, 'Unhandled promise rejection', reason);
    });
  },

  clear() {
    if (!isExtensionContextValid()) return;
    try {
      chrome.storage.local.set({ [LOG_KEY]: [] });
    } catch {
      // Extension was reloaded — ignore.
    }
  },

  getLogs() {
    if (!isExtensionContextValid()) {
      return Promise.resolve([]);
    }

    return new Promise((resolve) => {
      try {
        chrome.storage.local.get({ [LOG_KEY]: [] }, (data) => {
          if (chrome.runtime.lastError) {
            resolve([]);
            return;
          }
          resolve(data[LOG_KEY] || []);
        });
      } catch {
        resolve([]);
      }
    });
  },

  formatLogsForDisplay
};

if (typeof globalThis !== 'undefined') {
  globalThis.bsrConsole = bsrConsole;
  globalThis.isExtensionContextValid = isExtensionContextValid;
  globalThis.isContextInvalidatedError = isContextInvalidatedError;
}
})();
