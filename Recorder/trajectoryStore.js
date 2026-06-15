const SAVED_TRAJECTORIES_KEY = 'savedTrajectories';

function trajectoryToJsonl(record) {
  const lines = [
    JSON.stringify({
      _meta: true,
      id: record.id,
      name: record.name,
      savedAt: record.savedAt,
      sessionStartedAt: record.sessionStartedAt,
      sessionStoppedAt: record.sessionStoppedAt,
      startPageUrl: record.startPageUrl || null
    })
  ];

  const events = record.rawTrajectory || record.trajectory || [];
  for (const event of events) {
    lines.push(JSON.stringify(event));
  }

  return lines.join('\n');
}

function jsonlToRecord(jsonl) {
  const lines = jsonl.trim().split('\n').filter(Boolean);
  let meta = null;
  const rawTrajectory = [];

  for (const line of lines) {
    const obj = JSON.parse(line);
    if (obj._meta) {
      meta = obj;
    } else {
      rawTrajectory.push(obj);
    }
  }

  if (!meta) {
    throw new Error('JSONL missing metadata line');
  }

  return {
    id: meta.id,
    name: meta.name,
    savedAt: meta.savedAt,
    sessionStartedAt: meta.sessionStartedAt,
    sessionStoppedAt: meta.sessionStoppedAt,
    startPageUrl: meta.startPageUrl || null,
    rawTrajectory,
    jsonl
  };
}

function normalizeSteps(trajectoryData) {
  if (Array.isArray(trajectoryData)) return trajectoryData;
  if (trajectoryData?.rawTrajectory) return trajectoryData.rawTrajectory;
  if (trajectoryData?.trajectory) return trajectoryData.trajectory;
  if (trajectoryData?.cleanTrajectory) return trajectoryData.cleanTrajectory;
  return [];
}

function getSavedTrajectories() {
  return new Promise((resolve) => {
    chrome.storage.local.get({ [SAVED_TRAJECTORIES_KEY]: [] }, (data) => {
      resolve(data[SAVED_TRAJECTORIES_KEY] || []);
    });
  });
}

function saveTrajectoryRecord(record) {
  return getSavedTrajectories().then((list) => {
    const next = [...list, record];
    return new Promise((resolve) => {
      chrome.storage.local.set({ [SAVED_TRAJECTORIES_KEY]: next }, () => resolve(record));
    });
  });
}

function getTrajectoryById(id) {
  return getSavedTrajectories().then((list) => list.find((item) => item.id === id) || null);
}

function deleteTrajectoryById(id) {
  return getSavedTrajectories().then((list) => {
    const next = list.filter((item) => item.id !== id);
    return new Promise((resolve) => {
      chrome.storage.local.set({ [SAVED_TRAJECTORIES_KEY]: next }, () => resolve(true));
    });
  });
}

if (typeof globalThis !== 'undefined') {
  globalThis.trajectoryToJsonl = trajectoryToJsonl;
  globalThis.jsonlToRecord = jsonlToRecord;
  globalThis.normalizeSteps = normalizeSteps;
  globalThis.getSavedTrajectories = getSavedTrajectories;
  globalThis.saveTrajectoryRecord = saveTrajectoryRecord;
  globalThis.getTrajectoryById = getTrajectoryById;
  globalThis.deleteTrajectoryById = deleteTrajectoryById;
  globalThis.SAVED_TRAJECTORIES_KEY = SAVED_TRAJECTORIES_KEY;
}
