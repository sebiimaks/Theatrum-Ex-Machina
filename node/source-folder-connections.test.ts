import * as assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SourceFolderConnections,
  type SourceConnectionSession,
  type SourceFolderConnectionDependencies,
} from './source-folder-connections.ts';

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve: (value: T) => resolve(value) };
}

function fixture() {
  let session: SourceConnectionSession | undefined = {
    generation: 1,
    cataloguePath: '/catalogue.scaena',
    sources: [{ index: 0, path: '/media' }],
  };
  let availablePath: string | undefined;
  const changes: { index: number; connected: boolean; canonicalPath?: string }[] = [];
  const errors: unknown[] = [];
  const dependencies: SourceFolderConnectionDependencies = {
    captureSession: () => session,
    isCurrent: (snapshot, source) => snapshot.generation === session?.generation
      && snapshot.cataloguePath === session.cataloguePath
      && session.sources.some(current => current.index === source.index && current.path === source.path),
    probe: async () => availablePath,
    authorize: async () => true,
    connectionChanged: (_snapshot, source, connected, canonicalPath) => {
      changes.push({ index: source.index, connected, canonicalPath });
    },
    reportError: error => errors.push(error),
  };
  const coordinator = new SourceFolderConnections(dependencies);
  return {
    coordinator,
    dependencies,
    changes,
    errors,
    setAvailable: (value?: string) => { availablePath = value; },
    setSession: (value?: SourceConnectionSession) => { session = value; },
    statuses: () => changes.map(change => change.connected),
  };
}

test('a source unavailable at opening is reviewed and connected after it appears', async () => {
  const state = fixture();
  let prompts = 0;
  state.dependencies.authorize = async (_session, source, canonicalPath) => {
    prompts++;
    assert.equal(source.path, '/media');
    assert.equal(canonicalPath, '/mounted-media');
    return true;
  };

  await state.coordinator.refresh();
  await state.coordinator.refresh();
  assert.equal(prompts, 0);
  assert.deepEqual(state.statuses(), [false]);

  state.setAvailable('/mounted-media');
  await state.coordinator.refresh();
  await state.coordinator.refresh();
  assert.equal(prompts, 1);
  assert.deepEqual(state.statuses(), [false, true]);
  assert.equal(state.changes[1].canonicalPath, '/mounted-media');
});

test('authorization can restore a saved grant without asking again', async () => {
  const state = fixture();
  const savedGrants = new Set(['/mounted-media']);
  let permissionPrompts = 0;
  state.dependencies.authorize = async (_session, _source, canonicalPath) => {
    if (savedGrants.has(canonicalPath)) {
      return true;
    }
    permissionPrompts++;
    return false;
  };
  await state.coordinator.refresh();
  state.setAvailable('/mounted-media');
  await state.coordinator.refresh();
  assert.equal(permissionPrompts, 0);
  assert.deepEqual(state.statuses(), [false, true]);
});

test('denied permission never connects and remembered denial prevents repeat prompts', async () => {
  const state = fixture();
  let decision: boolean | undefined;
  let prompts = 0;
  state.dependencies.authorize = async () => {
    if (decision === undefined) {
      prompts++;
      decision = false;
    }
    return decision;
  };
  state.setAvailable('/media');
  await state.coordinator.refresh();
  await state.coordinator.refresh();
  assert.equal(prompts, 1);
  assert.deepEqual(state.statuses(), [false]);
  decision = true;
  await state.coordinator.refresh();
  assert.deepEqual(state.statuses(), [false, true]);
});

test('overlapping refreshes share work and present only one permission review', async () => {
  const state = fixture();
  const review = deferred<boolean>();
  const entered = deferred<void>();
  let prompts = 0;
  state.setAvailable('/media');
  state.dependencies.authorize = async () => {
    prompts++;
    entered.resolve();
    return review.promise;
  };
  const first = state.coordinator.refresh();
  await entered.promise;
  const second = state.coordinator.refresh();
  assert.equal(first, second);
  assert.equal(prompts, 1);
  review.resolve(true);
  await Promise.all([first, second]);
  assert.deepEqual(state.statuses(), [true]);
});

test('source reviews are serial and one failure does not prevent later sources', async () => {
  const state = fixture();
  state.setSession({
    generation: 1,
    cataloguePath: '/catalogue.scaena',
    sources: [{ index: 0, path: '/media' }, { index: 1, path: '/other-media' }],
  });
  const review = deferred<boolean>();
  const entered = deferred<void>();
  const reviewed: number[] = [];
  state.dependencies.probe = async source => source.path;
  state.dependencies.authorize = async (_session, source) => {
    reviewed.push(source.index);
    if (source.index === 0) {
      entered.resolve();
      await review.promise;
      throw new Error('Temporary authorization failure');
    }
    return true;
  };
  const pending = state.coordinator.refresh();
  await entered.promise;
  assert.deepEqual(reviewed, [0]);
  review.resolve(false);
  await pending;
  assert.deepEqual(reviewed, [0, 1]);
  assert.deepEqual(state.statuses(), [false, true]);
  assert.equal(state.errors.length, 1);
});

for (const change of ['catalogue', 'source', 'reset'] as const) {
  test(`a ${change} change while reviewing permission discards the pending result`, async () => {
    const state = fixture();
    const review = deferred<boolean>();
    const entered = deferred<void>();
    state.setAvailable('/media');
    state.dependencies.authorize = async () => {
      entered.resolve();
      return review.promise;
    };
    const pending = state.coordinator.refresh();
    await entered.promise;
    if (change === 'reset') {
      state.coordinator.reset();
    } else {
      state.setSession({
        generation: change === 'catalogue' ? 2 : 1,
        cataloguePath: '/catalogue.scaena',
        sources: [{ index: 0, path: change === 'source' ? '/replacement' : '/media' }],
      });
    }
    review.resolve(true);
    await pending;
    assert.deepEqual(state.changes, []);
    state.dependencies.authorize = async () => true;
    await state.coordinator.refresh();
    assert.deepEqual(state.statuses(), [true]);
  });
}

test('a stale probe cannot request permission for a previous catalogue', async () => {
  const state = fixture();
  const probe = deferred<string | undefined>();
  let prompts = 0;
  state.dependencies.probe = () => probe.promise;
  state.dependencies.authorize = async () => { prompts++; return true; };
  const pending = state.coordinator.refresh();
  state.setSession();
  probe.resolve('/media');
  await pending;
  assert.equal(prompts, 0);
  assert.deepEqual(state.changes, []);
});

for (const replacement of [undefined, '/different-media']) {
  test(`approval does not connect a root that ${replacement ? 'changes identity' : 'disappears'} during review`, async () => {
    const state = fixture();
    state.setAvailable('/media');
    state.dependencies.authorize = async () => {
      state.setAvailable(replacement);
      return true;
    };
    await state.coordinator.refresh();
    assert.deepEqual(state.statuses(), [false]);
  });
}

test('a change during the final probe cannot publish a connection to the old source', async () => {
  const state = fixture();
  const finalProbe = deferred<string | undefined>();
  const entered = deferred<void>();
  let probes = 0;
  state.dependencies.probe = async () => {
    if (++probes === 1) {
      return '/media';
    }
    entered.resolve();
    return finalProbe.promise;
  };
  const pending = state.coordinator.refresh();
  await entered.promise;
  state.setSession();
  finalProbe.resolve('/media');
  await pending;
  assert.deepEqual(state.changes, []);
});

test('connected roots report disconnection and can subsequently reconnect', async () => {
  const state = fixture();
  state.setAvailable('/media');
  await state.coordinator.refresh();
  state.setAvailable();
  await state.coordinator.refresh();
  state.setAvailable('/media');
  await state.coordinator.refresh();
  assert.deepEqual(state.statuses(), [true, false, true]);
});

test('a changed canonical identity disconnects before the replacement is reviewed', async () => {
  const state = fixture();
  state.setAvailable('/media');
  await state.coordinator.refresh();
  state.setAvailable('/replacement');
  state.dependencies.authorize = async (_session, _source, canonicalPath) => {
    assert.deepEqual(state.statuses(), [true, false]);
    assert.equal(canonicalPath, '/replacement');
    return false;
  };
  await state.coordinator.refresh();
  assert.deepEqual(state.statuses(), [true, false]);
});

test('a failed probe reports disconnection and does not prevent a later retry', async () => {
  const state = fixture();
  state.dependencies.probe = async () => { throw new Error('Temporary failure'); };
  await state.coordinator.refresh();
  assert.deepEqual(state.statuses(), [false]);
  assert.equal(state.errors.length, 1);
  state.dependencies.probe = async () => '/media';
  await state.coordinator.refresh();
  assert.deepEqual(state.statuses(), [false, true]);
});

test('new catalogue generations each receive initial connectivity notifications', async () => {
  const state = fixture();
  state.setAvailable('/media');
  await state.coordinator.refresh();
  state.setSession({
    generation: 2,
    cataloguePath: '/catalogue.scaena',
    sources: [{ index: 0, path: '/media' }],
  });
  await state.coordinator.refresh();
  assert.deepEqual(state.statuses(), [true, true]);
});

function flushChecks(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

test('a stalled root cannot block a healthy sibling or a new hub', async () => {
  const state = fixture();
  const slow = deferred<string>();
  let current: () => boolean;
  state.setSession({
    generation: 1,
    cataloguePath: '/catalogue.scaena',
    sources: [{ index: 0, path: '/slow' }, { index: 1, path: '/healthy' }],
  });
  state.dependencies.probe = async (source, isCurrent) => {
    if (source.index !== 0) { return source.path; }
    current = isCurrent;
    return slow.promise;
  };
  const first = state.coordinator.refresh();
  try {
    await flushChecks();
    assert.deepEqual(state.changes.map(change => change.canonicalPath), ['/healthy']);
    state.setSession({ generation: 2, cataloguePath: '/other.scaena', sources: [{ index: 0, path: '/new' }] });
    state.dependencies.probe = async source => source.path;
    const next = state.coordinator.refresh();
    assert.notEqual(first, next);
    await flushChecks();
    assert.equal(current(), false);
    assert.deepEqual(state.changes.map(change => change.canonicalPath), ['/healthy', '/new']);
    await Promise.all([first, next]);
  } finally {
    slow.resolve('/slow');
  }
  await flushChecks();
  assert.deepEqual(state.changes.map(change => change.canonicalPath), ['/healthy', '/new']);
  assert.deepEqual(state.errors, []);
});

test('a timed-out probe stays bounded across retries, including duplicate roots and a same-hub relink', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = fixture();
  const pending = deferred<string>();
  let current: () => boolean;
  let calls = 0;
  const reviews: string[] = [];
  state.dependencies.authorize = async (_session, source) => {
    reviews.push(source.path);
    return true;
  };
  state.dependencies.probe = async (source, isCurrent) => {
    if (source.path === '/local') { return source.path; }
    calls++;
    current = isCurrent;
    return pending.promise;
  };
  state.setSession({
    generation: 1, cataloguePath: '/catalogue.scaena',
    sources: [
      { index: 0, path: '/offline' }, { index: 1, path: '/offline/' },
      { index: 2, path: '/offline' }, { index: 3, path: '/local' },
    ],
  });
  const first = state.coordinator.refresh();
  await flushChecks();
  assert.deepEqual(reviews, ['/local']);
  assert.equal(calls, 1);
  assert.equal(current(), true);
  t.mock.timers.tick(5000);
  await first;
  assert.equal(current(), false);
  assert.equal(state.errors.length, 1);
  assert.deepEqual(state.statuses(), [true], 'a timeout also leaves duplicate source entries alone');
  for (let attempt = 0; attempt < 5; attempt++) { await state.coordinator.refresh(); }
  assert.equal(calls, 1);
  pending.resolve('/offline');
  await flushChecks();
  assert.deepEqual(reviews, ['/local']);
  await state.coordinator.refresh();
  assert.deepEqual(state.statuses(), [true, true, true, true]);
  const stale = deferred<string>();
  state.dependencies.probe = source => source.path === '/local' ? Promise.resolve(source.path) : stale.promise;
  const beforeRelink = state.coordinator.refresh();
  await flushChecks();
  state.setSession({ generation: 1, cataloguePath: '/catalogue.scaena', sources: [{ index: 0, path: '/local' }] });
  const afterRelink = state.coordinator.refresh();
  assert.notEqual(beforeRelink, afterRelink);
  await Promise.all([beforeRelink, afterRelink]);
  assert.equal(state.changes.at(-1).canonicalPath, '/local');
  stale.resolve('/offline');
  await flushChecks();
  assert.equal(state.changes.at(-1).canonicalPath, '/local');
});

test('an exhausted native I/O budget cannot grow with the source count or rapid hub changes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = fixture();
  const stalled = deferred<string>();
  let calls = 0;
  state.dependencies.probe = () => { calls++; return stalled.promise; };
  for (let generation = 1; generation <= 6; generation++) {
    state.setSession({
      generation, cataloguePath: '/catalogue.scaena',
      sources: Array.from({ length: 200 }, (_, index) => ({ index, path: '/root-' + generation + '-' + index })),
    });
    const check = state.coordinator.refresh();
    await flushChecks();
    assert.ok(calls > 1 && calls <= 3);
    t.mock.timers.tick(5000);
    await check;
  }
  assert.equal(state.changes.length, 0, 'neither pending nor unprobed sources are confirmed offline');
  assert.equal(state.errors.length, calls);
  stalled.resolve('/late');
  await flushChecks();
  assert.equal(state.changes.length, 0, 'late results never grant access');
  state.setSession({ generation: 7, cataloguePath: '/new.scaena', sources: [{ index: 0, path: '/local' }] });
  state.dependencies.probe = async source => source.path;
  await state.coordinator.refresh();
  assert.equal(state.changes.at(-1).canonicalPath, '/local');
});

test('a stalled confirmation does not hold the permission dialog queue', async () => {
  const state = fixture();
  state.setSession({
    generation: 1, cataloguePath: '/catalogue.scaena',
    sources: [{ index: 0, path: '/media' }, { index: 1, path: '/replacement' }],
  });
  const pending = deferred<string>();
  let probes = 0;
  state.dependencies.probe = async source => {
    if (source.index === 0 && ++probes > 1) { return pending.promise; }
    return source.path;
  };
  const first = state.coordinator.refresh();
  try {
    await flushChecks();
    assert.deepEqual(state.changes.map(change => change.canonicalPath), ['/replacement']);
  } finally {
    pending.resolve('/media');
  }
  await first;
  assert.deepEqual(state.changes.map(change => change.canonicalPath), ['/replacement', '/media']);
});

test('reset and hub changes cancel queued reviews without stacking permission dialogs', async () => {
  const state = fixture();
  const dialog = deferred<boolean>();
  const reviews: number[] = [];
  let current: () => boolean;
  state.dependencies.probe = async source => source.path;
  state.dependencies.authorize = async (session, _source, _canonicalPath, isCurrent) => {
    reviews.push(session.generation);
    if (session.generation === 1) {
      current = isCurrent;
      return dialog.promise;
    }
    return true;
  };
  const checks: Promise<void>[] = [];
  for (let generation = 1; generation <= 5; generation++) {
    state.setSession({
      generation, cataloguePath: '/catalogue.scaena',
      sources: [{ index: 0, path: '/media' }, { index: 1, path: '/other' }],
    });
    checks.push(state.coordinator.refresh());
    await flushChecks();
    assert.deepEqual(reviews, [1]);
    if (generation === 1) {
      assert.equal(current(), true);
      state.coordinator.reset();
      assert.equal(current(), false);
    }
  }
  dialog.resolve(true);
  await Promise.all(checks);
  assert.deepEqual(reviews, [1, 5, 5]);
  assert.deepEqual(state.statuses(), [true, true]);
});

test('startup shares one budget across all roots and retries only after native work finishes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = fixture();
  const pending = deferred<string>();
  const calls: string[] = [];
  let current: () => boolean;
  state.dependencies.probe = async (source, isCurrent) => {
    calls.push(source.path);
    if (source.path === '/slow') {
      current = isCurrent;
      return pending.promise;
    }
    if (source.path === '/denied') { throw new Error('not accessible'); }
    if (source.path === '/missing') { return undefined; }
    return source.path + '-real';
  };
  const healthy = Array.from({ length: 50 }, (_, i) => '/root' + i);
  const check = state.coordinator.probePaths(['/slow', '/slow', '/missing', '/denied', ...healthy, healthy[0]], () => true);
  await flushChecks();
  assert.equal(calls.length, healthy.length + 3);
  assert.equal(current(), true);
  t.mock.timers.tick(1500);
  const results = await check;
  assert.equal(current(), false);
  assert.equal(results.size, healthy.length);
  for (const path of healthy) { assert.equal(results.get(path), path + '-real'); }
  const retry = await state.coordinator.probePaths(['/slow', '/available'], () => true);
  assert.deepEqual([...retry], [['/available', '/available-real']]);
  state.setSession({
    cataloguePath: '/catalogue.scaena', generation: 1,
    sources: [{ index: 0, path: '/slow' }, { index: 1, path: '/local' }],
  });
  await state.coordinator.refresh();
  assert.ok(state.changes.some(change => change.canonicalPath === '/local-real'));
  assert.equal(calls.filter(root => root === '/slow').length, 1);
  pending.resolve('/late');
  await flushChecks();
  assert.equal(results.has('/slow'), false);
  await state.coordinator.refresh();
  assert.equal(state.changes.at(-1).canonicalPath, '/late');
});

test('startup checks cap native requests and skip saturated roots without extending the deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = fixture();
  const first = deferred<string>();
  const others = deferred<string>();
  let calls = 0;
  state.dependencies.probe = () => ++calls === 1 ? first.promise : others.promise;
  const paths = Array.from({ length: 500 }, (_, index) => '/root-' + index);
  const check = state.coordinator.probePaths(paths, () => true, 100);
  await flushChecks();
  assert.equal(calls, 3);
  t.mock.timers.tick(90);
  first.resolve('/one');
  await flushChecks();
  assert.equal(calls, 4);
  t.mock.timers.tick(10);
  const results = await check;
  assert.deepEqual([...results], [['/root-0', '/one']]);
  assert.equal((await state.coordinator.probePaths(['/other'], () => true)).size, 0);
  assert.equal(calls, 4);
  others.resolve('/late');
  await flushChecks();
  assert.equal(results.size, 1);
  assert.equal((await state.coordinator.probePaths(['/other'], () => true)).get('/other'), '/late');
});

test('superseding startup discards an earlier success and stops further root checks', async () => {
  const state = fixture();
  const pending = deferred<string>();
  let active = true;
  let calls = 0;
  state.dependencies.probe = async () => ++calls === 1 ? '/early' : pending.promise;
  const paths = Array.from({ length: 12 }, (_, index) => '/root-' + index);
  const check = state.coordinator.probePaths(paths, () => active);
  await flushChecks();
  assert.equal(calls, 4);
  active = false;
  pending.resolve('/late');
  assert.equal((await check).size, 0);
  assert.equal((await state.coordinator.probePaths(paths, () => false)).size, 0);
  assert.equal(calls, 4);
  assert.deepEqual(state.changes, []);
});

test('relinking one source does not disconnect a healthy sibling with an old probe still pending', async () => {
  const state = fixture();
  state.setSession({
    generation: 1, cataloguePath: '/catalogue.scaena',
    sources: [{ index: 0, path: '/media' }, { index: 1, path: '/other' }],
  });
  state.dependencies.probe = async source => source.path;
  await state.coordinator.refresh();
  state.changes.length = 0;
  const old = deferred<string>();
  state.dependencies.probe = source => source.index === 0 ? old.promise : Promise.resolve(source.path);
  const previous = state.coordinator.refresh();
  await flushChecks();
  state.setSession({
    generation: 1, cataloguePath: '/catalogue.scaena',
    sources: [{ index: 0, path: '/media' }, { index: 1, path: '/relinked' }],
  });
  await Promise.all([previous, state.coordinator.refresh()]);
  old.resolve('/changed');
  await flushChecks();
  state.dependencies.probe = async source => source.path;
  await state.coordinator.refresh();
  assert.deepEqual(state.changes, [{ index: 1, connected: true, canonicalPath: '/relinked' }]);
});

test('repeatedly slow roots cannot monopolise each poll after the native calls eventually return', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = fixture();
  const pending = deferred<string>();
  const again = deferred<string>();
  state.setSession({
    generation: 1, cataloguePath: '/catalogue.scaena',
    sources: Array.from({ length: 4 }, (_, index) => ({ index, path: '/root-' + index })),
  });
  state.dependencies.probe = async source => source.index === 3 ? source.path : pending.promise;
  const first = state.coordinator.refresh();
  await flushChecks();
  t.mock.timers.tick(5000);
  await first;
  pending.resolve('/late');
  await flushChecks();
  state.dependencies.probe = async source => source.index === 3 ? source.path : again.promise;
  const second = state.coordinator.refresh();
  await flushChecks();
  try {
    assert.ok(state.changes.some(change => change.canonicalPath === '/root-3'));
  } finally {
    again.resolve('/late');
    await second;
  }
});

test('a background timeout cannot cancel an active scan, but a confirmed disconnect still does', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = fixture();
  state.setAvailable('/media');
  await state.coordinator.refresh();
  const pending = deferred<string>();
  state.dependencies.probe = () => pending.promise;
  const check = state.coordinator.refresh();
  await flushChecks();
  t.mock.timers.tick(5000);
  await check;
  pending.resolve('/media');
  await flushChecks();
  assert.deepEqual(state.statuses(), [true], 'no disconnect while the operating system is still checking');
  state.dependencies.probe = async () => undefined;
  await state.coordinator.refresh();
  assert.deepEqual(state.statuses(), [true, false]);
});
