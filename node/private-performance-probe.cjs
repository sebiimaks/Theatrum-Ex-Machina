'use strict';

// Opt-in, synthetic benchmark instrumentation. Do not load from production.
// Working sets include shared pages. Their sampled sum is neither a unique
// physical-memory footprint nor a complete simultaneous peak. Main-thread
// timers can miss synchronous allocation spikes; lifetime OS peaks supplement
// them but cannot be assigned to an individual phase or summed across processes.
const { performance } = require('node:perf_hooks');
const SAMPLE_INTERVAL_MS = 100;
const LOOP_INTERVAL_MS = 20;
const PHASES = new Set(['baseline', 'firstUnlock', 'firstGallery', 'firstPaging', 'firstSettled',
  'firstLock', 'firstLocked', 'reopenUnlock', 'reopenGallery', 'reopenPaging', 'reopenSettled',
  'reopenLock', 'reopenLocked']);
const CATEGORIES = ['main', 'renderer', 'gpu', 'utility', 'other'];
const DELAY_BOUNDS_MS = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096];
const MAX_PROCESSES = 100;

function number(value) {
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new Error('Invalid numeric benchmark metric.');
  }
  return value;
}

function phaseName(name) {
  if (!PHASES.has(name)) { throw new Error('Unknown benchmark phase.'); }
  return name;
}

function category(type) {
  return type === 'Browser' ? 0 : type === 'Tab' ? 1 : type === 'GPU' ? 2 : type === 'Utility' ? 3 : 4;
}

function emptyCategories() {
  return Object.fromEntries(CATEGORIES.map(name => [name, 0]));
}

function newPhase() {
  return { elapsedMs: 0, samples: 0, maxSampleGapMs: 0, maxSampleCostMs: 0,
    sampledAggregateWorkingSetMaxKiB: 0, sampledCategoryWorkingSetMaxKiB: emptyCategories(),
    sampledMainRssMaxBytes: 0, sampledMainHeapUsedMaxBytes: 0, sampledMainHeapTotalMaxBytes: 0,
    sampledMainExternalMaxBytes: 0, sampledMainArrayBuffersMaxBytes: 0,
    loopIntervals: 0, loopDelayTotalMs: 0, loopDelayMaxMs: 0,
    loopDelayHistogram: Array(DELAY_BOUNDS_MS.length + 1).fill(0) };
}

function quantileUpperBound(phase, quantile) {
  if (!phase.loopIntervals) { return 0; }
  const rank = Math.ceil(phase.loopIntervals * quantile);
  let count = 0;
  for (let index = 0; index < phase.loopDelayHistogram.length; index++) {
    count += phase.loopDelayHistogram[index];
    if (count >= rank) { return DELAY_BOUNDS_MS[index] ?? phase.loopDelayMaxMs; }
  }
  return phase.loopDelayMaxMs;
}

function validateReport(value) {
  if (Array.isArray(value)) {
    if (value.length > 100) { throw new Error('Oversized benchmark metric array.'); }
    value.forEach(validateReport);
  } else if (value && typeof value === 'object') {
    if (Object.keys(value).length > 40) { throw new Error('Oversized benchmark metric object.'); }
    for (const [key, child] of Object.entries(value)) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,50}$/.test(key)) { throw new Error('Invalid benchmark metric key.'); }
      validateReport(child);
    }
  } else if (typeof value !== 'boolean') { number(value); }
}

function createPerformanceProbe(app) {
  if (!app || typeof app.getAppMetrics !== 'function') { throw new Error('App metrics unavailable.'); }
  const started = performance.now();
  const phases = {};
  const checkpoints = {};
  const processes = new Map();
  let active = phases.baseline = newPhase();
  let phaseStarted = started;
  let lastSample = started;
  let lastLoop = started;
  let stopped = false;
  let errors = 0;
  let maxMainLifetimeRssKiB = 0;
  let samples = 0;
  let finalReport;

  function requireActive() {
    if (stopped) { throw new Error('Benchmark probe has finished.'); }
  }

  function loopSample() {
    const now = performance.now();
    const delay = Math.max(0, now - lastLoop - LOOP_INTERVAL_MS);
    lastLoop = now;
    active.loopIntervals++;
    active.loopDelayTotalMs += delay;
    active.loopDelayMaxMs = Math.max(active.loopDelayMaxMs, delay);
    const bin = DELAY_BOUNDS_MS.findIndex(bound => delay <= bound);
    active.loopDelayHistogram[bin === -1 ? DELAY_BOUNDS_MS.length : bin]++;
  }

  function sample() {
    requireActive();
    const now = performance.now();
    const metrics = app.getAppMetrics();
    if (!Array.isArray(metrics) || metrics.length > MAX_PROCESSES) { throw new Error('Invalid app metrics.'); }
    const current = emptyCategories();
    const seen = new Set();
    for (const metric of metrics) {
      const identity = `${number(metric.pid)}:${number(metric.creationTime)}`;
      if (seen.has(identity)) { throw new Error('Duplicate process metric.'); }
      seen.add(identity);
      const code = category(metric.type);
      const workingSetKiB = number(metric.memory.workingSetSize);
      const lifetimePeakKiB = number(metric.memory.peakWorkingSetSize);
      current[CATEGORIES[code]] += workingSetKiB;
      let recorded = processes.get(identity);
      if (!recorded) {
        if (processes.size >= MAX_PROCESSES) { throw new Error('Too many benchmark processes.'); }
        recorded = { id: processes.size + 1, category: code, sampledWorkingSetMaxKiB: 0,
          lifetimePeakWorkingSetKiB: 0, lifetimePeakAvailable: false, samples: 0 };
        processes.set(identity, recorded);
      }
      if (recorded.category !== code) { throw new Error('Process category changed.'); }
      recorded.sampledWorkingSetMaxKiB = Math.max(recorded.sampledWorkingSetMaxKiB, workingSetKiB);
      recorded.lifetimePeakWorkingSetKiB = Math.max(recorded.lifetimePeakWorkingSetKiB, lifetimePeakKiB);
      recorded.lifetimePeakAvailable ||= lifetimePeakKiB > 0;
      recorded.samples++;
    }
    const memory = process.memoryUsage();
    const main = { rssBytes: number(memory.rss), heapUsedBytes: number(memory.heapUsed),
      heapTotalBytes: number(memory.heapTotal), externalBytes: number(memory.external),
      arrayBuffersBytes: number(memory.arrayBuffers) };
    const mainLifetimeRssKiB = number(process.resourceUsage().maxRSS);
    maxMainLifetimeRssKiB = Math.max(maxMainLifetimeRssKiB, mainLifetimeRssKiB);
    const aggregateWorkingSetKiB = number(Object.values(current).reduce((sum, value) => sum + value, 0));
    active.samples++; samples++;
    active.maxSampleGapMs = Math.max(active.maxSampleGapMs, now - lastSample);
    lastSample = now;
    active.sampledAggregateWorkingSetMaxKiB = Math.max(active.sampledAggregateWorkingSetMaxKiB, aggregateWorkingSetKiB);
    for (const name of CATEGORIES) {
      active.sampledCategoryWorkingSetMaxKiB[name] = Math.max(active.sampledCategoryWorkingSetMaxKiB[name], current[name]);
    }
    active.sampledMainRssMaxBytes = Math.max(active.sampledMainRssMaxBytes, main.rssBytes);
    active.sampledMainHeapUsedMaxBytes = Math.max(active.sampledMainHeapUsedMaxBytes, main.heapUsedBytes);
    active.sampledMainHeapTotalMaxBytes = Math.max(active.sampledMainHeapTotalMaxBytes, main.heapTotalBytes);
    active.sampledMainExternalMaxBytes = Math.max(active.sampledMainExternalMaxBytes, main.externalBytes);
    active.sampledMainArrayBuffersMaxBytes = Math.max(active.sampledMainArrayBuffersMaxBytes, main.arrayBuffersBytes);
    const sampleCostMs = performance.now() - now;
    active.maxSampleCostMs = Math.max(active.maxSampleCostMs, sampleCostMs);
    return { elapsedMs: now - started, processCount: metrics.length, aggregateWorkingSetKiB,
      categoryWorkingSetKiB: current, main, mainLifetimeRssKiB, sampleCostMs };
  }

  function timerSample(callback) {
    try { callback(); } catch { errors++; }
  }

  sample();
  const sampleTimer = setInterval(() => timerSample(sample), SAMPLE_INTERVAL_MS);
  const loopTimer = setInterval(() => timerSample(loopSample), LOOP_INTERVAL_MS);
  sampleTimer.unref(); loopTimer.unref();

  function setPhase(name) {
    requireActive(); phaseName(name);
    // Boundary samples account for a blocked interval before changing phase.
    // A boundary can produce a short extra heartbeat; histogram intervals are
    // observations, not an exact periodic scheduler trace.
    loopSample(); sample();
    const now = performance.now();
    active.elapsedMs += now - phaseStarted;
    active = phases[name] ??= newPhase();
    phaseStarted = now;
    lastSample = now;
    lastLoop = now;
  }

  async function checkpoint(name) {
    requireActive(); phaseName(name);
    const snapshot = sample();
    const processMemoryAvailable = typeof process.getProcessMemoryInfo === 'function';
    const memoryStarted = performance.now();
    const memory = processMemoryAvailable ? await process.getProcessMemoryInfo() : undefined;
    requireActive();
    snapshot.processMemory = { available: processMemoryAvailable,
      privateKiB: memory ? number(memory.private) : 0,
      sharedKiB: memory ? number(memory.shared) : 0,
      residentSetAvailable: memory?.residentSet !== undefined,
      residentSetKiB: memory?.residentSet === undefined ? 0 : number(memory.residentSet),
      collectionMs: performance.now() - memoryStarted };
    validateReport(snapshot);
    checkpoints[name] = snapshot;
    return snapshot;
  }

  function finish() {
    if (finalReport) { return finalReport; }
    requireActive();
    clearInterval(sampleTimer); clearInterval(loopTimer);
    timerSample(loopSample); timerSample(sample);
    const now = performance.now();
    active.elapsedMs += now - phaseStarted;
    stopped = true;
    const reportPhases = Object.fromEntries(Object.entries(phases).map(([name, value]) => [name, {
      ...value, loopDelayMeanMs: value.loopIntervals ? value.loopDelayTotalMs / value.loopIntervals : 0,
      loopDelayP50UpperMs: quantileUpperBound(value, .5), loopDelayP95UpperMs: quantileUpperBound(value, .95),
      loopDelayP99UpperMs: quantileUpperBound(value, .99),
    }]));
    finalReport = { elapsedMs: now - started, samples, errors, passed: errors === 0,
      sampleIntervalMs: SAMPLE_INTERVAL_MS, loopIntervalMs: LOOP_INTERVAL_MS,
      aggregateIsSampled: true, aggregateCountsSharedPages: true, processPeaksAreLifetime: true,
      maxMainLifetimeRssKiB, loopDelayBoundsMs: DELAY_BOUNDS_MS, phases: reportPhases,
      checkpoints, processes: [...processes.values()] };
    validateReport(finalReport);
    return finalReport;
  }

  return { setPhase, sample, checkpoint, finish };
}

module.exports = { createPerformanceProbe };
