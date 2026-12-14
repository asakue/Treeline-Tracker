import { describe, it, expect, beforeEach } from 'vitest';
import {
  InMemoryServerDataDriver,
  createEmptyServerDataDocument,
} from '../server-data-document';
import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  ServerDataError,
  createServerDataStore,
  type ServerDataStore,
} from '../server-data-store';

function buildStore(startAt = 1_700_000_000_000) {
  const driver = new InMemoryServerDataDriver();
  let clock = startAt;
  const store = createServerDataStore(driver, { now: () => (clock += 1000) });
  return { store, driver };
}

async function expectStoreError(promise: Promise<unknown>, code: string, status: number) {
  await expect(promise).rejects.toBeInstanceOf(ServerDataError);
  await promise.catch((error: ServerDataError) => {
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
  });
}

describe('Server data store — groups', () => {
  let store: ServerDataStore;

  beforeEach(() => {
    ({ store } = buildStore());
  });

  it('applies defaults on create and starts at version 1', async () => {
    const group = await store.createGroup({ name: '  Эльбрус  ', location: 'Кавказ' });

    expect(group.id).toMatch(/^grp_/);
    expect(group.name).toBe('Эльбрус');
    expect(group.version).toBe(1);
    expect(group.distance).toBe('0 км');
    expect(group.difficulty).toBe('Средне');
    expect(group.safeRadiusMeters).toBe(500);
    expect(group.hikers).toEqual([]);
    expect(group.createdAt).toBeGreaterThan(0);
  });

  it('rejects records without a name or location', async () => {
    await expectStoreError(store.createGroup({ name: '', location: 'X' }), 'VALIDATION_ERROR', 400);
    await expectStoreError(store.createGroup({ name: 'X', location: '   ' }), 'VALIDATION_ERROR', 400);
  });

  it('enforces optimistic concurrency and increments the version', async () => {
    const created = await store.createGroup({ name: 'Маршрут', location: 'Кавказ' });

    const updated = await store.updateGroup(created.id, { name: 'Маршрут 2' }, created.version);
    expect(updated.version).toBe(2);
    expect(updated.name).toBe('Маршрут 2');
    expect(updated.createdAt).toBe(created.createdAt);

    // A second writer that still holds version 1 must not silently overwrite version 2.
    await expectStoreError(
      store.updateGroup(created.id, { name: 'Устаревшая правка' }, created.version),
      'VERSION_CONFLICT',
      409
    );

    const fresh = await store.getGroup(created.id);
    expect(fresh?.name).toBe('Маршрут 2');
  });

  it('treats a missing version as "no precondition" (last write wins)', async () => {
    const created = await store.createGroup({ name: 'A', location: 'B' });
    const updated = await store.updateGroup(created.id, { name: 'C' });
    expect(updated.version).toBe(2);
  });

  it('reports a missing record instead of creating one implicitly', async () => {
    await expectStoreError(store.updateGroup('grp_missing', { name: 'X' }), 'NOT_FOUND', 404);
    expect(await store.deleteGroup('grp_missing')).toBe(false);
  });

  it('never mutates another group when adding or removing a member', async () => {
    const first = await store.createGroup({ name: 'Первая', location: 'A' });
    const second = await store.createGroup({ name: 'Вторая', location: 'B' });

    const member = {
      id: 'hiker-1',
      name: 'Иван',
      avatar: '',
      status: 'На тропе' as const,
      battery: 80,
      coords: '43.3, 42.4',
      lastUpdate: 'только что',
      lastUpdateTimestamp: 1_700_000_000_000,
    };

    const withMember = await store.addMember(first.id, member);
    expect(withMember.hikers).toHaveLength(1);
    expect(withMember.version).toBe(2);

    const secondAfter = await store.getGroup(second.id);
    expect(secondAfter?.hikers).toHaveLength(0);
    expect(secondAfter?.version).toBe(1);

    const withoutMember = await store.removeMember(first.id, 'hiker-1');
    expect(withoutMember.hikers).toHaveLength(0);
  });

  it('rejects prototype-polluting identifiers', async () => {
    await expectStoreError(store.getGroup('__proto__'), 'INVALID_IDENTIFIER', 400);
    await expectStoreError(store.getProfile('constructor'), 'INVALID_IDENTIFIER', 400);
    await expectStoreError(
      store.upsertLocation({
        hikerId: '__proto__',
        timestamp: Date.now(),
        latitude: 43,
        longitude: 42,
        privacyMode: 'NORMAL',
      }),
      'INVALID_IDENTIFIER',
      400
    );
  });
});

describe('Server data store — pagination', () => {
  it('returns stable pages with total/hasMore instead of silently truncating', async () => {
    const { store } = buildStore();
    for (let index = 0; index < 12; index += 1) {
      await store.createGroup({ name: `Группа ${index}`, location: 'Кавказ' });
    }

    const first = await store.listGroups({ limit: 5 });
    expect(first.items).toHaveLength(5);
    expect(first.total).toBe(12);
    expect(first.hasMore).toBe(true);

    const last = await store.listGroups({ limit: 5, offset: 10 });
    expect(last.items).toHaveLength(2);
    expect(last.hasMore).toBe(false);

    const ids = new Set([...first.items, ...last.items].map((group) => group.id));
    expect(ids.size).toBe(7);

    // Newest first, deterministic across calls.
    const again = await store.listGroups({ limit: 5 });
    expect(again.items.map((group) => group.id)).toEqual(first.items.map((group) => group.id));
    expect(again.items[0].createdAt).toBeGreaterThanOrEqual(again.items[4].createdAt ?? 0);
  });

  it('clamps hostile paging parameters', async () => {
    const { store } = buildStore();
    const page = await store.listGroups({ limit: 100_000, offset: -5 });
    expect(page.limit).toBe(MAX_PAGE_LIMIT);
    expect(page.offset).toBe(0);

    const fallback = await store.listGroups({ limit: Number.NaN });
    expect(fallback.limit).toBe(DEFAULT_PAGE_LIMIT);
  });
});

describe('Server data store — routes, locations, profiles, emergencies', () => {
  it('archives a route once and exposes it only with includeArchived', async () => {
    const { store } = buildStore();
    const route = await store.createRoute({ name: 'Трек', location: 'Кавказ', path: [[43.3, 42.4]] });

    expect(route.version).toBe(1);
    expect(route.path).toEqual([[43.3, 42.4]]);

    const archived = await store.updateRoute(route.id, { isArchived: true }, route.version);
    expect(archived.isArchived).toBe(true);
    expect(archived.archivedAt).toBeGreaterThan(0);
    expect(archived.version).toBe(2);

    const visible = await store.listRoutes();
    expect(visible.total).toBe(0);

    const all = await store.listRoutes({ includeArchived: true });
    expect(all.total).toBe(1);
  });

  it('keeps one live position per hiker and validates coordinates', async () => {
    const { store } = buildStore();
    await store.upsertLocation({
      hikerId: 'hiker-1',
      timestamp: 1,
      latitude: 43.1,
      longitude: 42.1,
      privacyMode: 'NORMAL',
    });
    await store.upsertLocation({
      hikerId: 'hiker-1',
      timestamp: 2,
      latitude: 43.2,
      longitude: 42.2,
      privacyMode: 'REDUCED',
    });

    const locations = await store.listLocations();
    expect(Object.keys(locations)).toEqual(['hiker-1']);
    expect(locations['hiker-1'].latitude).toBe(43.2);

    await expectStoreError(
      store.upsertLocation({
        hikerId: 'hiker-2',
        timestamp: 3,
        latitude: 200,
        longitude: 42,
        privacyMode: 'NORMAL',
      }),
      'VALIDATION_ERROR',
      400
    );
  });

  it('creates a default profile once and ignores privileged fields', async () => {
    const { store } = buildStore();
    const initial = await store.getProfile('user-1');
    expect(initial.displayName).toBe('Мой профиль');
    expect(initial.privacyMode).toBe('NORMAL');

    const same = await store.getProfile('user-1');
    expect(same.updatedAt).toBe(initial.updatedAt);

    const updated = await store.updateProfile('user-1', {
      displayName: 'Инструктор',
      role: 'admin',
      bio: 'x'.repeat(900),
    });
    expect(updated.displayName).toBe('Инструктор');
    expect(updated.bio?.length).toBe(500);
    expect(updated).not.toHaveProperty('role');
  });

  it('tracks SOS lifecycle newest-first and records the resolver once', async () => {
    const { store } = buildStore();
    const first = await store.createEmergency({
      senderId: 'hiker-1',
      senderName: 'Иван',
      type: 'SOS_SIGNAL',
      message: 'Помогите',
    });
    const second = await store.createEmergency({
      senderId: 'hiker-2',
      senderName: 'Пётр',
      type: 'MEDICAL_EMERGENCY',
      message: 'Травма',
    });

    expect(first.status).toBe('ACTIVE');
    const list = await store.listEmergencies();
    expect(list.total).toBe(2);
    expect(list.items[0].id).toBe(second.id);

    const resolved = await store.resolveEmergency(first.id, 'Спасатель');
    expect(resolved.status).toBe('RESOLVED');
    expect(resolved.acknowledgedBy).toEqual(['Спасатель']);

    const resolvedTwice = await store.resolveEmergency(first.id, 'Спасатель');
    expect(resolvedTwice.acknowledgedBy).toEqual(['Спасатель']);

    await expectStoreError(store.resolveEmergency('sos_missing', 'Спасатель'), 'NOT_FOUND', 404);
    await expectStoreError(store.resolveEmergency('__proto__', 'X'), 'INVALID_IDENTIFIER', 400);
  });

  it('keeps data across store instances sharing one driver (no global state)', async () => {
    const driver = new InMemoryServerDataDriver(createEmptyServerDataDocument());
    const first = createServerDataStore(driver);
    const created = await first.createGroup({ name: 'Живая группа', location: 'Кавказ' });

    const second = createServerDataStore(driver);
    const reloaded = await second.getGroup(created.id);
    expect(reloaded?.name).toBe('Живая группа');
  });
});

describe('Server data store — synthetic demo data is never persisted', () => {
  const simulatedMember = {
    id: 'sim-1',
    name: 'Участник (демо)',
    avatar: '',
    status: 'На тропе' as const,
    battery: 80,
    coords: '43.3° с.ш., 42.4° в.д.',
    lastUpdate: 'только что',
    lastUpdateTimestamp: 1_700_000_000_000,
    source: 'simulated' as const,
  };

  it('refuses to create or update a group containing simulated members', async () => {
    const { store } = buildStore();

    await expectStoreError(
      store.createGroup({ name: 'Демо', location: 'Кавказ', hikers: [simulatedMember] }),
      'VALIDATION_ERROR',
      400
    );

    const created = await store.createGroup({ name: 'Реальная', location: 'Кавказ' });
    await expectStoreError(
      store.updateGroup(created.id, { hikers: [simulatedMember] }),
      'VALIDATION_ERROR',
      400
    );
    await expectStoreError(store.addMember(created.id, simulatedMember), 'VALIDATION_ERROR', 400);

    // The rejected writes left the stored group untouched.
    const stored = await store.getGroup(created.id);
    expect(stored?.hikers).toEqual([]);
    expect(stored?.version).toBe(1);
  });

  it('refuses to store synthetic telemetry', async () => {
    const { store } = buildStore();

    await expectStoreError(
      store.upsertLocation({
        hikerId: 'sim-1',
        timestamp: 1_700_000_000_000,
        latitude: 43.3,
        longitude: 42.4,
        privacyMode: 'NORMAL',
        source: 'simulated',
      }),
      'VALIDATION_ERROR',
      400
    );

    expect(await store.listLocations()).toEqual({});
  });
});

describe('Server data store — member positions are stored numerically', () => {
  const legacyMember = {
    id: 'm1',
    name: 'Иван Петров',
    avatar: '',
    status: 'На тропе' as const,
    battery: 80,
    coords: '43.3550° с.ш., 42.4392° в.д.',
    lastUpdate: 'только что',
    lastUpdateTimestamp: 1_700_000_000_000,
  };

  it('migrates a legacy label-only member on write', async () => {
    const { store } = buildStore();
    const group = await store.createGroup({
      name: 'Группа',
      location: 'Приэльбрусье',
      hikers: [legacyMember],
    });

    const stored = (await store.getGroup(group.id))!.hikers[0];
    expect(stored.latitude).toBe(43.355);
    expect(stored.longitude).toBe(42.4392);
    expect(stored.coords).toBe('43.3550° с.ш., 42.4392° в.д.');
  });

  it('rejects a half-specified or out-of-range position', async () => {
    const { store } = buildStore();
    const group = await store.createGroup({ name: 'Группа', location: 'Кавказ' });

    await expectStoreError(
      store.addMember(group.id, { ...legacyMember, latitude: 43.35, coords: undefined }),
      'VALIDATION_ERROR',
      400
    );
    await expectStoreError(
      store.addMember(group.id, { ...legacyMember, latitude: 43.35, longitude: 200 }),
      'VALIDATION_ERROR',
      400
    );

    const reloaded = await store.getGroup(group.id);
    expect(reloaded?.hikers).toEqual([]);
  });
});
