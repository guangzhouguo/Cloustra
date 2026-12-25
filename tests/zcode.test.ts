import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZCodeAdapter } from '../src/server/adapters/zcode.js';

let home: string;
let index: DatabaseSync;
let history: DatabaseSync;
let adapter: ZCodeAdapter;

function task(id = 'sess-one', title = 'First session', updated = 1000, archived = 0, deleted = 0, workspace = '/fixture/project') {
  index.prepare('INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, workspace, title, 'glm-5', updated, archived, deleted, 'completed', workspace);
  history.prepare('INSERT OR IGNORE INTO session VALUES (?)').run(id);
}

function message(id: string, sequence: number, role = 'assistant', visibility = 'visible', session = 'sess-one') {
  history.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)')
    .run(id, session, sequence, 1000 + sequence, JSON.stringify({ role, semantics: { uiVisibility: visibility } }));
}

function part(id: string, messageId: string, sequence: number, body: Record<string, unknown>, session = 'sess-one') {
  history.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, messageId, session, sequence, 1000 + sequence, JSON.stringify(body));
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'mac-butler-zcode-')));
  mkdirSync(join(home, 'v2'));
  mkdirSync(join(home, 'cli', 'db'), { recursive: true });
  index = new DatabaseSync(join(home, 'v2', 'tasks-index.sqlite'));
  index.exec(`CREATE TABLE tasks (task_id TEXT NOT NULL, workspace_path TEXT, title TEXT, model TEXT,
    updated_at INTEGER, archived INTEGER, deleted INTEGER, task_status TEXT, workspace_key TEXT NOT NULL,
    PRIMARY KEY (workspace_key, task_id))`);
  history = new DatabaseSync(join(home, 'cli', 'db', 'db.sqlite'));
  history.exec(`CREATE TABLE session (id TEXT PRIMARY KEY);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT)`);
  adapter = new ZCodeAdapter({ zcodeHome: home });
});

afterEach(() => {
  index.close();
  history.close();
  rmSync(home, { recursive: true, force: true });
});

describe('ZCode local sessions', () => {
  test('resolves a uniquely bound native image artifact without reading or changing its payload', async () => {
    task();
    message('upload', 1, 'user');
    const uri = 'zcode-artifact://sess-one/tool-result-11111111-1111-4111-8111-111111111111';
    const dir = join(home, 'cli', 'artifacts', 'sess-one');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'attachment-tool-result-11111111-1111-4111-8111-111111111111.txt');
    const payload = 'data:image/png;base64,PRIVATE_IMAGE_PAYLOAD';
    writeFileSync(path, payload);
    part('image', 'upload', 1, { type: 'file', mime: 'image/png', filename: '截图.png', url: uri,
      metadata: { artifactUri: uri, storageKind: 'artifact', recoverability: 'provider_ready' } });
    const detail = await adapter.read('sess-one');
    expect(detail.items[0]).toMatchObject({ role: 'user', text: '', imageSources: [{
      id: 'image', name: '截图.png', path, encoding: 'image-data-url',
    }] });
    expect(detail.items[0].readWarning).toBeUndefined();
    expect(detail.items[0].hasUnshownAttachments).not.toBe(true);
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_IMAGE_PAYLOAD');
    expect(readFileSync(path, 'utf8')).toBe(payload);
  });

  test('uses an existing exact native image cache file without creating a cache', async () => {
    task();
    message('upload', 1, 'user');
    const uri = 'zcode-artifact://sess-one/tool-result-22222222-2222-4222-8222-222222222222';
    const dir = join(home, 'cli', 'image-cache', 'sess-one');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `image-${createHash('sha256').update(uri).digest('hex').slice(0, 32)}.jpg`);
    writeFileSync(path, Buffer.from([0xff, 0xd8, 0xff]));
    part('image', 'upload', 1, { type: 'file', mime: 'image/jpeg', url: uri,
      metadata: { artifactUri: uri, storageKind: 'artifact', recoverability: 'provider_ready' } });
    const item = (await adapter.read('sess-one')).items[0];
    expect(item.imageSources).toEqual([{ id: 'image', name: '图片.jpg', path }]);
    expect(existsSync(join(home, 'cli', 'artifacts'))).toBe(false);
  });

  test('accepts only an ordinary local image path explicitly bound to a native file part', async () => {
    task();
    message('upload', 1, 'user');
    const path = join(home, 'photo.png');
    writeFileSync(path, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    part('image', 'upload', 1, { type: 'file', mime: 'image/png', url: path, source: { type: 'file', path },
      metadata: { storageKind: 'local_ref' } });
    part('prose', 'upload', 2, { type: 'text', text: `# Files mentioned by the user:\n\n## photo.png: ${path}\nImage attachment: true` });
    const items = (await adapter.read('sess-one')).items;
    expect(items[0].imageSources).toEqual([{ id: 'image', name: 'photo.png', path }]);
    expect(items[1]).not.toHaveProperty('imageSources');
  });

  test('keeps ambiguous, missing, foreign-session, malformed, non-image and mismatched artifacts unavailable', async () => {
    task();
    message('upload', 1, 'user');
    const uri = 'zcode-artifact://sess-one/tool-result-33333333-3333-4333-8333-333333333333';
    const dir = join(home, 'cli', 'artifacts', 'sess-one');
    mkdirSync(dir, { recursive: true });
    for (const prefix of ['first', 'second']) writeFileSync(join(dir, `${prefix}-tool-result-33333333-3333-4333-8333-333333333333.txt`), 'PRIVATE_IMAGE_PAYLOAD');
    const variants = [
      { url: uri },
      { url: uri.replace('33333333-3333-', '44444444-4444-') },
      { url: uri.replace('sess-one', 'other-session') },
      { url: `${uri}?token=PRIVATE_QUERY` },
      { url: `${uri}#fragment` },
      { url: uri.replace('sess-one', 'user@sess-one') },
      { url: uri, artifactUri: uri + '-mismatch' },
      { url: uri, mime: 'image/svg+xml' },
      { url: uri, mime: 'application/pdf' },
      { url: 'https://example.com/private.png' },
      { url: 'zcode-artifact://sess-one/../../private' },
    ];
    for (const [index, variant] of variants.entries()) part(`unavailable-${index}`, 'upload', index, {
      type: 'file', mime: variant.mime ?? 'image/png', url: variant.url,
      metadata: { artifactUri: variant.artifactUri ?? variant.url, storageKind: 'artifact', recoverability: 'provider_ready' },
    });
    for (const item of (await adapter.read('sess-one')).items) {
      expect(item).not.toHaveProperty('imageSources');
      expect(item).toMatchObject({ readWarning: 'attachment', hasUnshownAttachments: true });
    }
  });

  test('rejects artifact symlinks and does not escape the native session directory', async () => {
    task();
    message('upload', 1, 'user');
    const uri = 'zcode-artifact://sess-one/tool-result-55555555-5555-4555-8555-555555555555';
    const dir = join(home, 'cli', 'artifacts', 'sess-one');
    mkdirSync(dir, { recursive: true });
    const privatePath = join(home, 'private.txt');
    writeFileSync(privatePath, 'PRIVATE_IMAGE_PAYLOAD');
    symlinkSync(privatePath, join(dir, 'attachment-tool-result-55555555-5555-4555-8555-555555555555.txt'));
    part('symlink', 'upload', 1, { type: 'file', mime: 'image/png', url: uri,
      metadata: { artifactUri: uri, storageKind: 'artifact', recoverability: 'provider_ready' } });
    expect((await adapter.read('sess-one')).items[0]).toMatchObject({ readWarning: 'attachment', hasUnshownAttachments: true });
    expect((await adapter.read('sess-one')).items[0]).not.toHaveProperty('imageSources');
  });

  test('rejects symlinked session directories and local references with unknown MIME or mismatched source paths', async () => {
    task();
    message('upload', 1, 'user');
    const uri = 'zcode-artifact://sess-one/tool-result-66666666-6666-4666-8666-666666666666';
    const external = join(home, 'elsewhere');
    mkdirSync(external);
    writeFileSync(join(external, 'attachment-tool-result-66666666-6666-4666-8666-666666666666.txt'), 'PRIVATE_DATA');
    mkdirSync(join(home, 'cli', 'artifacts'));
    symlinkSync(external, join(home, 'cli', 'artifacts', 'sess-one'));
    part('directory-link', 'upload', 1, { type: 'file', mime: 'image/png', url: uri,
      metadata: { artifactUri: uri, storageKind: 'artifact', recoverability: 'provider_ready' } });
    const path = join(external, 'image.png');
    writeFileSync(path, 'PRIVATE_DATA');
    const linkedDirectory = join(home, 'linked');
    symlinkSync(external, linkedDirectory);
    const variants = [
      { mime: '__proto__', url: path, path },
      { mime: 'image/png', url: path, path: join(home, 'different.png') },
      { mime: 'image/png', url: join(linkedDirectory, 'image.png'), path: join(linkedDirectory, 'image.png') },
    ];
    for (const [i, variant] of variants.entries()) part(`local-${i}`, 'upload', i + 2, {
      type: 'file', mime: variant.mime, url: variant.url, source: { type: 'file', path: variant.path }, metadata: { storageKind: 'local_ref' },
    });
    for (const item of (await adapter.read('sess-one')).items) {
      expect(item).not.toHaveProperty('imageSources');
      expect(item.hasUnshownAttachments).toBe(true);
    }
  });

  test('lists native IDs, excludes deleted rows and applies archive, literal search and pagination filters', async () => {
    task();
    task('sess-two', "Alice's 100%_done", 2000, 1);
    task('sess-three', 'Deleted', 3000, 0, 1);
    expect(adapter.available()).toBe(true);
    const page = await adapter.list({ limit: 1, offset: 0 });
    expect(page).toMatchObject({ total: 2, offset: 0, limit: 1 });
    expect(page.items[0]).toMatchObject({ sourceId: 'sess-two', provider: 'zcode', archived: true,
      updatedAt: '1970-01-01T00:00:02.000Z', state: 'completed', stateSource: 'persisted',
      capabilities: { read: true, send: false, interrupt: false } });
    expect((await adapter.list({ archived: false })).items.map((x) => x.sourceId)).toEqual(['sess-one']);
    expect((await adapter.list({ search: '%' })).items.map((x) => x.sourceId)).toEqual(['sess-two']);
    expect((await adapter.list({ search: "' OR 1=1 --" })).total).toBe(0);
    await expect(adapter.read('sess-three')).rejects.toThrow('Session not found');
  });

  test('distinguishes duplicate native task IDs by workspace and reads history with the native ID', async () => {
    task('sess-one', 'First workspace');
    task('sess-one', 'Second workspace', 1000, 0, 0, '/fixture/other');
    message('answer-message', 1);
    part('answer', 'answer-message', 1, { type: 'text', text: 'Original stored history' });
    const page = await adapter.list();
    expect(page.items).toHaveLength(2);
    expect(new Set(page.items.map((x) => x.id)).size).toBe(2);
    expect(page.items.every((x) => x.id.length <= 200)).toBe(true);
    expect(page.items.every((x) => x.sourceId === 'sess-one')).toBe(true);
    expect((await adapter.list()).items.map((x) => x.id)).toEqual(page.items.map((x) => x.id));
    for (const session of page.items) {
      const detail = await adapter.read(session.id);
      expect(detail.session).toMatchObject({ id: session.id, title: session.title, cwd: session.cwd, sourceId: 'sess-one' });
      expect(detail.items.map((x) => x.text)).toEqual(['Original stored history']);
    }
    await expect(adapter.read('sess-one')).rejects.toThrow('Ambiguous session');
    await expect(adapter.read('sess-one::0000000000000000')).rejects.toThrow('Session not found');
  });

  test('retains unique legacy IDs while returning the same stable selector as the index', async () => {
    task();
    const [session] = (await adapter.list()).items;
    expect(session.id).toMatch(/^sess-one::[a-f0-9]{16}$/);
    expect((await adapter.read('sess-one')).session.id).toBe(session.id);
  });

  test('returns unavailable sources without creating files or claiming empty history is complete', async () => {
    const missing = new ZCodeAdapter({ zcodeHome: join(home, 'absent') });
    expect(missing.available()).toBe(false);
    expect((await missing.list()).items).toEqual([]);
    expect(existsSync(join(home, 'absent'))).toBe(false);
    task();
    history.exec('DROP TABLE part');
    const detail = await adapter.read('sess-one');
    expect(detail).toMatchObject({ coverage: 'unknown', totalItems: null, items: [] });
    expect(detail.usage.contextWindow).toBeNull();
  });

  test('uses message and part sequence for the newest bounded history, keeping sessions separate', async () => {
    task();
    task('sess-two');
    message('first', 1, 'user');
    message('second', 2);
    message('other', 1, 'user', 'visible', 'sess-two');
    part('one', 'first', 100, { type: 'text', text: 'Question' });
    part('three', 'second', 2, { type: 'text', text: 'Answer second' });
    part('two', 'second', 1, { type: 'text', text: 'Answer first' });
    part('other-part', 'other', 1, { type: 'text', text: 'Other session' }, 'sess-two');
    const detail = await adapter.read('sess-one', 2);
    expect(detail.items.map((x) => x.text)).toEqual(['Answer first', 'Answer second']);
    expect(detail).toMatchObject({ totalItems: 3, coverage: 'partial' });
    expect((await adapter.read('sess-one', 200)).items.map((x) => x.role)).toEqual(['user', 'assistant', 'assistant']);
  });

  test('hides private reasoning, hidden system prompts, synthetic text and raw tool arguments', async () => {
    task();
    message('visible', 1);
    message('hidden', 2, 'user', 'hidden');
    part('answer', 'visible', 1, { type: 'text', text: 'Visible answer' });
    part('reasoning', 'visible', 2, { type: 'reasoning', text: 'PRIVATE_REASONING' });
    part('synthetic', 'visible', 3, { type: 'text', synthetic: true, text: 'PRIVATE_REMINDER' });
    part('tool', 'visible', 4, { type: 'tool', tool: 'Read', state: { status: 'completed', input: { secret: 'PRIVATE_INPUT' }, output: 'PRIVATE_OUTPUT' } });
    part('step', 'visible', 5, { type: 'step-finish', tokens: {} });
    part('hidden-part', 'hidden', 1, { type: 'text', text: 'PRIVATE_SYSTEM' });
    const detail = await adapter.read('sess-one');
    expect(detail.items.map((x) => x.id)).toEqual(['answer', 'tool']);
    expect(detail.items[1]).toMatchObject({ role: 'tool', kind: 'tool' });
    expect(detail.items[1].text).toContain('Read');
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_');
    expect(detail.coverageNote).toBeTruthy();
  });

  test('projects native tool state outcomes without exposing their input, output or error details', async () => {
    task();
    message('visible', 1);
    // Native ZCode tool state discriminants: pending / running / completed / error.
    part('running', 'visible', 1, { type: 'tool', tool: 'Read', state: {
      status: 'running', input: { path: 'PRIVATE_INPUT' }, title: 'PRIVATE_TITLE', metadata: {}, time: { start: 1000 },
    } });
    part('completed', 'visible', 2, { type: 'tool', tool: 'Read', state: {
      status: 'completed', input: { path: 'PRIVATE_INPUT' }, output: 'PRIVATE_OUTPUT', title: 'PRIVATE_TITLE', metadata: {}, time: { start: 1000, end: 1001 },
    } });
    part('error', 'visible', 3, { type: 'tool', tool: 'Read', state: {
      status: 'error', input: { path: 'PRIVATE_INPUT' }, error: 'PRIVATE_ERROR', metadata: {}, time: { start: 1000, end: 1001 },
    } });
    part('pending', 'visible', 4, { type: 'tool', tool: 'Read', state: { status: 'pending', input: {}, raw: 'PRIVATE_RAW' } });
    part('unknown', 'visible', 5, { type: 'tool', tool: 'Read', state: { status: 'future-state' } });
    part('malformed', 'visible', 6, { type: 'tool', tool: 'Read', state: { status: { name: 'error' } } });
    part('answer', 'visible', 7, { type: 'text', text: 'Visible answer', state: { status: 'error' } });

    const detail = await adapter.read('sess-one');
    expect(detail.items.slice(0, 3)).toMatchObject([
      { id: 'running', role: 'tool', activityStatus: 'inProgress' },
      { id: 'completed', role: 'tool', activityStatus: 'completed' },
      { id: 'error', role: 'tool', activityStatus: 'failed' },
    ]);
    for (const item of detail.items.slice(3)) expect(item).not.toHaveProperty('activityStatus');
    expect(detail.items[6]).toMatchObject({ role: 'assistant', text: 'Visible answer' });
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_');
  });

  test('makes corrupted, unsupported, attachment and oversized records visibly partial', async () => {
    task();
    message('visible', 1);
    part('long', 'visible', 1, { type: 'text', text: 'A'.repeat(40000) });
    part('file', 'visible', 2, { type: 'file', mime: 'image/png', url: 'PRIVATE_FILE_URL' });
    part('unknown', 'visible', 3, { type: 'new-format', secret: 'PRIVATE_UNKNOWN' });
    part('broken', 'visible', 4, { type: 'text' });
    history.prepare('UPDATE part SET data=? WHERE id=?').run('{broken', 'broken');
    part('missing-text', 'visible', 5, { type: 'text' });
    const detail = await adapter.read('sess-one');
    expect(detail).toMatchObject({ totalItems: 5, coverage: 'partial' });
    expect(detail.items).toMatchObject([
      { id: 'long', readWarning: 'truncated' },
      { id: 'file', readWarning: 'attachment' },
      { id: 'unknown', readWarning: 'unreadable' },
      { id: 'broken', readWarning: 'unreadable' },
      { id: 'missing-text', readWarning: 'unreadable' },
    ]);
    expect(detail.items[0].text.length).toBeLessThan(33000);
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_');
  });

  test('sees current WAL changes without modifying source databases or their WAL contents', async () => {
    index.exec('PRAGMA journal_mode=WAL');
    history.exec('PRAGMA journal_mode=WAL');
    task();
    message('visible', 1);
    part('answer', 'visible', 1, { type: 'text', text: 'Before' });
    expect((await adapter.read('sess-one')).items[0].text).toBe('Before');
    history.prepare('UPDATE part SET data=? WHERE id=?').run(JSON.stringify({ type: 'text', text: 'After' }), 'answer');
    const paths = ['v2/tasks-index.sqlite', 'v2/tasks-index.sqlite-wal', 'cli/db/db.sqlite', 'cli/db/db.sqlite-wal'];
    const before = paths.map((p) => readFileSync(join(home, p)));
    expect((await adapter.read('sess-one')).items[0].text).toBe('After');
    await adapter.list();
    expect(paths.map((p) => readFileSync(join(home, p)))).toEqual(before);
  });
});
