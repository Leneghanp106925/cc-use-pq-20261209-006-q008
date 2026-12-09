import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Desk } from '../plant/desk.js';
import { Register } from '../plant/store.js';
import { sampleAt, makeReport } from '../plant/demo.js';

// Synthetic rule: metals upper limit 10 -> 5 mg/kg from 2026-12-10, plus a
// garment attachment check added on the same effective day.
const change = {
  actor: 'han', request: 'rule-1', effective: '2026-12-10',
  scope: '连体衣重金属与附件', styles: ['romper'], note: '演示制度换版',
  items: [
    { code: 'metals', upper: 5 },
    { code: 'softener', upper: 0.1 },
    { code: 'pull', lower: 45 },
    { code: 'shrink', lower: -3, upper: 3 },
    { code: 'appearance', lower: 3, upper: 5 },
    { code: 'attach', lower: 3, upper: 5 },
  ],
};

function scheduleAt(day) {
  return () => day + 'T02:00:00.000Z';
}

function fixture(t, day = '2026-12-09') {
  const folder = mkdtempSync(join(tmpdir(), 'quality-rules-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'desk.json');
  const clock = scheduleAt(day);
  const desk = new Desk(new Register(file, () => sampleAt(clock)), clock);
  return { desk, file, folder };
}

function folderPath(desk) {
  return desk.register.path;
}

function report(lot, code, revision, value, request, target = 'material') {
  return { ...makeReport({ target, lot, code }, revision, value), actor: 'wei', request };
}

function release(desk, id, request = 'release-' + id, outcome = 'released') {
  const observed = desk.inspection(id);
  return desk.decide(id, { actor: 'han', request,
    expectedVersion: observed.release.decision?.version ?? 0,
    fingerprint: observed.inspection.fingerprint, note: '模拟处置', outcome });
}

function shipForm(desk, id, request, quantity = 10, overrides = {}) {
  const stock = desk.inventory(id);
  return {
    actor: 'lin', request, reference: 'OUT-' + request, destination: '模拟门店',
    quantity, expectedRemaining: stock.remaining, decision: stock.decision,
    fingerprint: stock.fingerprint, ...overrides,
  };
}

test('主管登记的制度版本带适用日期与款式范围，越权与同日重复被拒', t => {
  const { desk } = fixture(t);
  const before = desk.rules();
  assert.equal(before.active.romper.version, 0);
  assert.equal(before.active.romper.scope, '模拟目录默认项目');
  assert.deepEqual(before.active.romper.items.map(row => row.code).sort(),
    ['appearance', 'metals', 'pull', 'shrink', 'softener']);
  assert.throws(() => desk.registerRule({ ...change, actor: 'wei', request: 'x' }), { code: 'role' });
  assert.throws(() => desk.registerRule({ ...change, effective: '2026-02-30', request: 'x' }), { code: 'date' });
  assert.throws(() => desk.registerRule({ ...change, styles: ['unknown'], request: 'x' }), { code: 'style' });
  assert.throws(() => desk.registerRule({ ...change,
    items: [{ code: 'metals', upper: 5.001 }, { code: 'attach', lower: 3 }], request: 'x' }),
  { code: 'limit' });
  assert.throws(() => desk.registerRule({ ...change,
    items: [{ code: 'metals', upper: 5 }, { code: 'attach' }], request: 'x' }), { code: 'limit' });
  assert.throws(() => desk.registerRule({ ...change, items: [{ code: 'metals', upper: 5 }, { code: 'metals', upper: 4 }], request: 'x' }),
    { code: 'item-code' });
  assert.deepEqual(desk.rules(), before);
  const saved = desk.registerRule({ ...change, request: 'rule-1' });
  assert.equal(saved.rule.version, 1);
  assert.equal(saved.rule.effective, '2026-12-10');
  assert.deepEqual(saved.rule.styles, ['romper']);
  // Registered on 12-09 for 12-10: it is visible but not yet active.
  assert.equal(desk.rules().rules[0].effective, '2026-12-10');
  assert.equal(desk.rules().active.romper.version, 0);
  assert.equal(desk.rules().active.jacket.version, 0);
  const tomorrow = new Desk(new Register(folderPath(desk)), scheduleAt('2026-12-10'));
  assert.deepEqual(tomorrow.rules().active.romper, {
    version: 1, effective: '2026-12-10', recordedAt: '2026-12-09T02:00:00.000Z',
    scope: '连体衣重金属与附件', styles: ['romper'],
    items: saved.rule.items.map(item => ({ ...item })),
  });
  assert.equal(tomorrow.rules().active.jacket.version, 0);
  assert.deepEqual(tomorrow.rules().active.jacket.items.map(item => item.code).sort(),
    ['appearance', 'metals', 'pull', 'shrink', 'softener']);
  const replay = desk.registerRule({ ...change, request: 'rule-1' });
  assert.equal(replay.replayed, true);
  assert.equal(replay.rule.version, 1);
  assert.throws(() => desk.registerRule({ ...change, request: 'rule-2' }), { code: 'rule-exists' });
  // Another effective date for another style is allowed and numbered later.
  const jacket = desk.registerRule({ ...change, request: 'rule-3', styles: ['jacket'], effective: '2026-12-11' });
  assert.equal(jacket.rule.version, 2);
});

test('生效前后按当天制度判断，旧报告在新阈值下重算并要求新增附件', t => {
  const before = fixture(t, '2026-12-09').desk;
  const first = release(before, 'G-101');
  assert.equal(first.decision.rule.version, 0);
  const old = before.inspection('G-101');
  assert.equal(old.inspection.rule.version, 0);
  assert.equal(old.inspection.items.length, 6);

  const { desk, file } = fixture(t, '2026-12-10');
  desk.registerRule({ ...change, request: 'rule-1' });
  const now = desk.inspection('G-101');
  assert.equal(now.inspection.day, '2026-12-10');
  assert.equal(now.inspection.rule.version, 1);
  assert.equal(now.inspection.rule.effective, '2026-12-10');
  // metals 8 mg/kg: valid on 12-09, outside the 5 mg/kg limit on 12-10.
  const metals = now.inspection.items.filter(row => row.code === 'metals');
  assert.equal(metals.length, 2);
  assert.ok(metals.every(row => row.result === 'failed' && row.limits.upper === 5));
  // Old reports for softener/pull/shrink/appearance remain valid and accepted.
  const unchanged = now.inspection.items.filter(row => row.code !== 'metals' && row.code !== 'attach');
  assert.ok(unchanged.every(row => row.result === 'passed' && row.report.revision === 1));
  // The attachment check is new: its report has never been received.
  const attach = now.inspection.items.find(row => row.code === 'attach');
  assert.equal(attach.result, 'missing');
  assert.equal(attach.ruleVersion, 1);
  assert.deepEqual(now.inspection.shortfalls.map(row => [row.code, row.result, row.reason]), [
    ['metals', 'failed', 'outside-limit'], ['metals', 'failed', 'outside-limit'],
    ['attach', 'missing', 'missing-report'],
  ]);
  // Nothing is auto-accepted: unreviewed, and no stock may leave.
  assert.deepEqual([now.release.status, now.inventory.available], ['unreviewed', 0]);
  assert.equal(desk.dashboard().quantities.available, 0);
  assert.equal(desk.dashboard().batches.find(row => row.id === 'G-101').rule, 1);
  // G-102 is a romper too, so it also needs the attachment check; G-201 is a
  // jacket and its rule is untouched.
  assert.equal(desk.inspection('G-102').inspection.rule.version, 1);
  assert.equal(desk.inspection('G-201').inspection.rule.version, 0);
  assert.equal(desk.inspection('G-201').inspection.items.length, 9);
  const reopened = new Desk(new Register(file), scheduleAt('2026-12-10'));
  assert.deepEqual(reopened.inspection('G-101'), now);
});

test('已出货部分保留原凭证，在库部分须补新增项目后才可再出库', t => {
  const day1 = fixture(t, '2026-12-09');
  const first = release(day1.desk, 'G-101');
  const original = shipForm(day1.desk, 'G-101', 'ship-a', 40);
  const sent = day1.desk.ship('G-101', original);
  assert.equal(sent.move.rule, 0);
  const issued = day1.desk.certificate('G-101', 1);
  // Reload the same archive under the new effective day and register the change.
  const day2 = new Desk(new Register(day1.file), scheduleAt('2026-12-10'));
  day2.registerRule({ ...change, request: 'rule-1' });
  const after = day2.inspection('G-101');
  assert.equal(after.inventory.shipped, 40);
  assert.equal(after.inventory.remaining, 80);
  assert.equal(after.release.status, 'recheck');
  assert.equal(after.inventory.available, 0);
  // The original certificate and its measurements are still readable as issued.
  assert.deepEqual(day2.certificate('G-101', 1), issued);
  const shippedEvidence = day2.certificate('G-101', 1).evidence.find(row => row.code === 'metals' && row.lot === 'CT-21');
  assert.equal(shippedEvidence.report.value, 8);
  assert.equal(shippedEvidence.result, 'passed');
  assert.throws(() => day2.ship('G-101', shipForm(day2, 'G-101', 'ship-b', 20)),
    { code: 'not-released' });
  // The warehouse retry of the original shipment still returns the original receipt.
  const replay = day2.ship('G-101', original);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.move, sent.move);

  // Only the shortfall is supplied: new metals values within 5 and an attach report.
  day2.submitReport(report('CT-21', 'metals', 2, 4.5, 'fix-shell'));
  day2.submitReport(report('SN-17', 'metals', 2, 4.5, 'fix-snap'));
  assert.equal(day2.inspection('G-101').inspection.result, 'incomplete');
  day2.submitReport(report('G-101', 'attach', 1, 4, 'attach-g1', 'garment'));
  const ready = day2.inspection('G-101');
  assert.equal(ready.inspection.result, 'passed');
  assert.deepEqual(ready.inspection.shortfalls, []);
  assert.equal(ready.inspection.items.find(row => row.code === 'attach').report.value, 4);
  const next = release(day2, 'G-101', 'release-r2');
  assert.equal(next.decision.version, 2);
  assert.equal(next.decision.rule.version, 1);
  assert.deepEqual(next.decision.requirements.map(row => [row.code, row.result]),
    ready.inspection.items.map(row => [row.code, row.result]));
  assert.equal(day2.inventory('G-101').available, 80);
  const again = day2.ship('G-101', shipForm(day2, 'G-101', 'ship-c', 30));
  assert.equal(again.move.rule, 1);
  assert.equal(again.stock.remaining, 50);
  // The old certificate did not change just because a new decision was signed.
  assert.deepEqual(day2.certificate('G-101', 1), issued);
  const trace = day2.trace('CT-21');
  assert.deepEqual(trace.usage.find(row => row.batch === 'G-101').decisions.map(row => [row.version, row.rule]),
    [[1, 0], [2, 1]]);
});

test('生效日边界：前一日按旧制度，当日按新制度，新制度签发后仍不追改旧出货', t => {
  const { desk } = fixture(t, '2026-12-10');
  desk.registerRule({ ...change, request: 'rule-1' });
  const onDay = desk.inspection('G-201');
  assert.equal(onDay.inspection.rule.version, 0, 'jacket is outside the romper scope');
  const romper = desk.inspection('G-101');
  const oldValue = romper.inspection.items.find(row => row.code === 'metals' && row.lot === 'CT-21').report.value;
  assert.equal(oldValue, 8);
  // Appending an item to a rule version must not rewrite what was recorded.
  const stored = desk.rules().rules.find(row => row.version === 1);
  assert.equal(stored.effective, '2026-12-10');
  assert.deepEqual(stored.items.map(row => [row.code, row.upper, row.lower]), [
    ['metals', 5, null], ['softener', 0.1, null], ['pull', null, 45],
    ['shrink', 3, -3], ['appearance', 5, 3], ['attach', 5, 3],
  ]);
});
