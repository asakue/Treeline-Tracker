import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServerDataStore } from '@/core/data/server-data-store';
import { FileServerDataDriver } from '../file-server-data-driver';

let dataDirectory: string;

beforeEach(() => {
  dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'treeline-data-test-'));
});

afterEach(() => {
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

function storeIn(directory: string) {
  const driver = new FileServerDataDriver(directory);
  return { store: createServerDataStore(driver), driver };
}

describe('FileServerDataDriver — durability', () => {
  it('survives a process-style restart (new driver instance, same directory)', async () => {
    const created = await storeIn(dataDirectory).store.createGroup({
      name: 'Поход на Эльбрус',
      location: 'Кабардино-Балкария',
    });

    const { store: reopened, driver } = storeIn(dataDirectory);

    const reloaded = await reopened.getGroup(created.id);
    expect(reloaded?.name).toBe('Поход на Эльбрус');
    expect(reloaded?.version).toBe(1);
    expect(fs.existsSync(driver.path)).toBe(true);
  });

  it('persists routes, profiles, positions and SOS events together', async () => {
    const { store } = storeIn(dataDirectory);

    await store.createRoute({ name: 'Траверс', location: 'Кавказ', path: [[43.3, 42.4]] });
    await store.updateProfile('user-7', { displayName: 'Инструктор' });
    await store.upsertLocation({
      hikerId: 'user-7',
      timestamp: 1,
      latitude: 43.3,
      longitude: 42.4,
      privacyMode: 'NORMAL',
    });
    await store.createEmergency({
      senderId: 'user-7',
      senderName: 'Инструктор',
      type: 'SOS_SIGNAL',
      message: 'Нужна помощь',
    });

    const { store: reopened } = storeIn(dataDirectory);

    expect((await reopened.listRoutes()).total).toBe(1);
    expect((await reopened.getProfile('user-7')).displayName).toBe('Инструктор');
    expect(Object.keys(await reopened.listLocations())).toEqual(['user-7']);
    expect((await reopened.listEmergencies()).total).toBe(1);
  });

  it('leaves no temporary files behind', async () => {
    const { store } = storeIn(dataDirectory);
    await store.createGroup({ name: 'A', location: 'B' });

    const leftovers = (await fsp.readdir(dataDirectory)).filter((name) => name.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('serializes concurrent mutations without losing writes', async () => {
    const { store } = storeIn(dataDirectory);

    await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        store.createGroup({ name: `Группа ${index}`, location: 'Кавказ' })
      )
    );

    const page = await store.listGroups({ limit: 500 });
    expect(page.total).toBe(25);

    const { store: reopened } = storeIn(dataDirectory);
    expect((await reopened.listGroups({ limit: 500 })).total).toBe(25);
  });

  it('picks up writes made by another process instead of overwriting them', async () => {
    const { store, driver } = storeIn(dataDirectory);
    await store.createGroup({ name: 'Локальная', location: 'A' });

    // Simulate a second instance writing the same document.
    const document = JSON.parse(await fsp.readFile(driver.path, 'utf8'));
    document.groups.push({
      id: 'grp_external',
      name: 'Из другого процесса',
      location: 'B',
      distance: '0 км',
      difficulty: 'Средне',
      hikers: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      version: 1,
    });
    await fsp.writeFile(driver.path, JSON.stringify(document, null, 2), 'utf8');
    const future = new Date(Date.now() + 5_000);
    await fsp.utimes(driver.path, future, future);

    const groups = await store.listGroups({ limit: 10 });
    expect(groups.total).toBe(2);
    expect(groups.items.some((group) => group.id === 'grp_external')).toBe(true);

    // A mutation after the external change must keep both records.
    await store.createGroup({ name: 'Ещё одна', location: 'C' });
    const { store: reopened } = storeIn(dataDirectory);
    expect((await reopened.listGroups({ limit: 10 })).total).toBe(3);
  });
});

describe('FileServerDataDriver — corruption recovery', () => {
  it('quarantines a corrupt document and keeps serving', async () => {
    const { driver } = storeIn(dataDirectory);
    await fsp.mkdir(dataDirectory, { recursive: true });
    await fsp.writeFile(driver.path, '{ this is not json', 'utf8');

    const { store } = storeIn(dataDirectory);
    const empty = await store.listGroups();
    expect(empty.total).toBe(0);

    const quarantined = (await fsp.readdir(dataDirectory)).filter((name) =>
      name.startsWith('server-data.json.corrupt-')
    );
    expect(quarantined).toHaveLength(1);

    // The store keeps working after the recovery.
    await store.createGroup({ name: 'После восстановления', location: 'Кавказ' });
    expect((await store.listGroups()).total).toBe(1);
  });

  it('rejects a document with an unsupported schema version', async () => {
    const { driver } = storeIn(dataDirectory);
    await fsp.writeFile(
      driver.path,
      JSON.stringify({ version: 99, profiles: {}, groups: [], routes: [], locations: {}, emergencies: [] }),
      'utf8'
    );

    const { store } = storeIn(dataDirectory);
    expect((await store.listGroups()).total).toBe(0);
  });
});
