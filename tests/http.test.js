import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bundle } from '../frontend-pipeline/bundle.js';
import { openDesk } from '../launch.js';
import { makeReport } from '../plant/demo.js';

async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'quality-http-'));
  const dist = join(folder, 'dist');
  const manifest = await bundle(dist);
  const station = await openDesk({ dist, port: 0, file: join(folder, 'desk.json') });
  t.after(async () => {
    await new Promise(resolve => station.service.close(resolve));
    await rm(folder, { recursive: true, force: true });
  });
  const read = async path => {
    const response = await fetch(station.origin + path);
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
  const post = async (path, body) => {
    const response = await fetch(station.origin + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { ...station, read, post, manifest, dist };
}

test('真实 HTTP 校验隔离当前、旧版本和仓储办理', async t => {
  const { read, post } = await fixture(t);
  const overview = await read('/api/dashboard');
  assert.equal(overview.status, 200);
  assert.equal(overview.body.batches.length, 3);
  assert.equal(overview.body.quantities.initial, 260);
  const detail = await read('/api/batches/G-101');
  const matrix = detail.body.inspection;
  const form = {
    actor: 'han', request: 'approve', outcome: 'released',
    expectedVersion: 0, fingerprint: matrix.fingerprint, note: '确认模拟证据',
  };
  const released = await post('/api/batches/G-101/decision', form);
  assert.equal(released.status, 200);
  assert.equal(released.body.inventory.available, 120);
  const stock = (await read('/api/batches/G-101/stock')).body;
  const shipment = {
    actor: 'lin', request: 'ship', expectedRemaining: stock.remaining, decision: stock.decision,
    fingerprint: stock.fingerprint, reference: 'OUT-1', destination: '模拟仓', quantity: 30,
  };
  const sent = await post('/api/batches/G-101/ship', shipment);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.stock.remaining, 90);
  const certificate = await read('/api/batches/G-101/certificate?version=1&download=1');
  assert.match(certificate.headers.get('content-disposition'), /G-101-v1.json/);
  const changed = await post('/api/reports', { ...makeReport(matrix.items[0], 2, 20),
    actor: 'wei', request: 'correction' });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.affected.length, 2);
  const current = (await read('/api/batches/G-101/stock')).body;
  assert.equal(current.release, 'recheck');
  assert.equal(current.available, 0);
  assert.deepEqual((await read('/api/batches/G-101/certificate?version=1')).body, certificate.body);
  const repeat = await post('/api/batches/G-101/ship', shipment);
  assert.equal(repeat.body.replayed, true);
  assert.deepEqual(repeat.body.move, sent.body.move);
  const fresh = await post('/api/batches/G-101/ship', { ...shipment, request: 'new', reference: 'OUT-2',
    expectedRemaining: current.remaining, fingerprint: current.fingerprint });
  assert.equal(fresh.status, 409);
  assert.equal(fresh.body.code, 'not-released');
  const trace = await read('/api/trace/CT-21');
  assert.equal(trace.body.totals.shipped, 30);
  assert.equal(trace.body.totals.available, 0);
});

test('HTTP 输入、缺失资源和重复编号给出明确可分辨的状态', async t => {
  const { read, post, origin } = await fixture(t);
  for (const [route, code] of [
    ['/api/batches/MISSING', 'batch'],
    ['/api/trace/FAKE', 'lot'],
    ['/api/other', 'route'],
    ['/api/batches/G-101/certificate?version=1', 'certificate'],
  ]) {
    const response = await read(route);
    assert.equal(response.status, 404);
    assert.equal(response.body.code, code);
  }
  const badVersion = await read('/api/batches/G-101/certificate?version=-2');
  assert.equal(badVersion.status, 400);
  assert.equal(badVersion.body.code, 'version');
  const forgedRole = await post('/api/reports', { actor: 'lin', request: 'test' });
  assert.equal(forgedRole.status, 403);
  assert.equal(forgedRole.body.code, 'role');
  const broken = await fetch(origin + '/api/reports', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{"actor":' });
  assert.equal(broken.status, 400);
  assert.equal((await broken.json()).code, 'json');
  const text = await fetch(origin + '/api/reports', { method: 'POST', body: 'text' });
  assert.equal(text.status, 415);
  const duplicate = await post('/api/batches', {
    actor: 'lin', request: 'duplicate', id: 'G-101', style: 'romper',
    manufactured: '2026-12-08', quantity: 1, parts: [],
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, 'batch-exists');
  assert.equal((await read('/api/dashboard')).body.revision, 0);
});

test('HTTP 制度版本公开登记、查看与生效日切换', async t => {
  const { read, post } = await fixture(t);
  const catalog = await read('/api/catalog');
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.rules.active.romper.version, 0);
  assert.equal(catalog.body.rules.day, '2026-12-09');
  const rule = {
    actor: 'han', request: 'rules-1', effective: '2026-12-10',
    scope: '连体衣换版', styles: ['romper'], note: '演示',
    items: [
      { code: 'metals', upper: 5 }, { code: 'softener', upper: 0.1 },
      { code: 'pull', lower: 45 }, { code: 'shrink', lower: -3, upper: 3 },
      { code: 'appearance', lower: 3, upper: 5 }, { code: 'attach', lower: 3, upper: 5 },
    ],
  };
  const registered = await post('/api/rules', rule);
  assert.equal(registered.status, 200);
  assert.equal(registered.body.rule.effective, '2026-12-10');
  assert.equal(registered.body.active.romper.version, 0);
  const listed = await read('/api/rules');
  assert.equal(listed.body.rules.length, 1);
  assert.equal(listed.body.rules[0].scope, '连体衣换版');
  const forged = await post('/api/rules', { ...rule, actor: 'lin', request: 'forged' });
  assert.equal(forged.status, 403);
  assert.equal(forged.body.code, 'role');
  const repeated = await post('/api/rules', { ...rule, request: 'rules-2' });
  assert.equal(repeated.status, 409);
  assert.equal(repeated.body.code, 'rule-exists');
  // A warehouse shipment on the effective day is judged by the new rule, even
  // though the archive was seeded under the default rubric.
  const stock = (await read('/api/batches/G-101/stock')).body;
  const decision = (await read('/api/batches/G-101')).body;
  assert.equal(decision.inspection.rule.version, 0);
  const shipment = await post('/api/batches/G-101/ship', {
    actor: 'lin', request: 'early', expectedRemaining: stock.remaining,
    decision: stock.decision, fingerprint: stock.fingerprint,
    reference: 'OUT-E', destination: '模拟仓', quantity: 5,
  });
  assert.equal(shipment.status, 409);
  assert.equal(shipment.body.code, 'not-released');
});

test('真正跨生效日重启后按新制度核验，原凭证仍可下载', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'quality-http-rules-'));
  const dist = join(folder, 'dist');
  await bundle(dist);
  const file = join(folder, 'desk.json');
  const day1 = await openDesk({ dist, port: 0, file, clock: () => '2026-12-09T02:00:00.000Z' });
  const post = async (station, path, body) => {
    const response = await fetch(station.origin + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  t.after(async () => { await rm(folder, { recursive: true, force: true }); });
  try {
    const detail = await (await fetch(day1.origin + '/api/batches/G-101')).json();
    const sign = await post(day1, '/api/batches/G-101/decision', {
      actor: 'han', request: 'r1', outcome: 'released', expectedVersion: 0,
      fingerprint: detail.inspection.fingerprint, note: '旧制度放行',
    });
    assert.equal(sign.status, 200);
    const stock = (await (await fetch(day1.origin + '/api/batches/G-101/stock')).json());
    const shipment = {
      actor: 'lin', request: 's1', expectedRemaining: stock.remaining, decision: stock.decision,
      fingerprint: stock.fingerprint, reference: 'OUT-1', destination: '模拟仓', quantity: 40,
    };
    const shipped = await post(day1, '/api/batches/G-101/ship', shipment);
    assert.equal(shipped.status, 200);
    assert.equal(shipped.body.move.rule, 0);
    const certificate = await (await fetch(day1.origin + '/api/batches/G-101/certificate?version=1')).json();
    await new Promise(resolve => day1.service.close(resolve));

    const day2 = await openDesk({ dist, port: 0, file, clock: () => '2026-12-10T02:00:00.000Z' });
    t.after(async () => { await new Promise(resolve => day2.service.close(resolve)); });
    const rule = await post(day2, '/api/rules', {
      actor: 'han', request: 'rule-b', effective: '2026-12-10', scope: '换版',
      styles: ['romper'], note: '演示换版',
      items: [{ code: 'metals', upper: 5 }, { code: 'softener', upper: 0.1 },
        { code: 'pull', lower: 45 }, { code: 'shrink', lower: -3, upper: 3 },
        { code: 'appearance', lower: 3, upper: 5 }, { code: 'attach', lower: 3, upper: 5 }],
    });
    assert.equal(rule.status, 200);
    assert.equal(rule.body.active.romper.version, 1);
    const now = await (await fetch(day2.origin + '/api/batches/G-101')).json();
    assert.equal(now.inspection.rule.version, 1);
    assert.equal(now.inspection.shortfalls.length, 3);
    assert.deepEqual([now.release.status, now.inventory.available, now.inventory.shipped],
      ['recheck', 0, 40]);
    assert.deepEqual(await (await fetch(day2.origin + '/api/batches/G-101/certificate?version=1')).json(),
      certificate);
    const download = await fetch(day2.origin + '/api/batches/G-101/certificate?version=1&download=1');
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /G-101-v1.json/);
    const sent = (await (await fetch(day2.origin + '/api/batches/G-101/stock')).json());
    const blocked = await post(day2, '/api/batches/G-101/ship', {
      actor: 'lin', request: 's2', expectedRemaining: sent.remaining, decision: sent.decision,
      fingerprint: sent.fingerprint, reference: 'OUT-2', destination: '模拟仓', quantity: 20,
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'not-released');
    const replay = await post(day2, '/api/batches/G-101/ship', shipment);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replayed, true);
    assert.deepEqual(replay.body.move, shipped.body.move);
    const dashboard = (await (await fetch(day2.origin + '/api/dashboard')).json());
    assert.equal(dashboard.batches.find(row => row.id === 'G-101').rule, 1);
    assert.equal(dashboard.quantities.available, 0);
    const trace = (await (await fetch(day2.origin + '/api/trace/CT-21')).json());
    assert.equal(trace.totals.shipped, 40);
    assert.equal(trace.totals.available, 0);
    assert.deepEqual(trace.usage.find(row => row.batch === 'G-101').decisions.map(row => [row.version, row.rule]),
      [[1, 0]]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('实际构建资源的分包入口、响应类型和字节长度相符', async t => {
  const { origin, manifest, dist } = await fixture(t);
  assert.notEqual(manifest.default, manifest.full);
  const defaultHTML = await (await fetch(origin)).text();
  const fullHTML = await (await fetch(origin + '/?mode=full')).text();
  assert.ok(defaultHTML.includes(manifest.default));
  assert.ok(fullHTML.includes(manifest.full));
  assert.ok(defaultHTML.includes('合成'));
  const entry = manifest.chunks.find(chunk => chunk.file === manifest.default);
  assert.ok(entry.dynamic.length >= 4);
  const full = manifest.chunks.find(chunk => chunk.file === manifest.full);
  assert.equal(full.dynamic.length, 0);
  assert.ok(entry.bytes < full.bytes / 2);
  for (const row of manifest.chunks) {
    const response = await fetch(origin + '/assets/' + row.file);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.match(response.headers.get('cache-control'), /immutable/);
    const body = Buffer.from(await response.arrayBuffer());
    assert.equal(body.length, row.bytes);
    assert.deepEqual(body, await readFile(join(dist, row.file)));
  }
  const css = await fetch(origin + '/assets/' + manifest.css);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  const missing = await fetch(origin + '/assets/unknown.js');
  assert.equal(missing.status, 404);
});
