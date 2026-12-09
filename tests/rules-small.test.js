import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Desk } from '../plant/desk.js';
import { Register, validateSnapshot } from '../plant/store.js';
import { sampleAt } from '../plant/demo.js';

const clock = day => () => day + 'T02:00:00.000Z';
const rule = {
  actor: 'han', request: 'r', effective: '2026-12-10', scope: '连体衣换版',
  styles: ['romper'],
  items: [
    { code: 'metals', upper: 5 }, { code: 'softener', upper: 0.1 },
    { code: 'pull', lower: 45 }, { code: 'shrink', lower: -3, upper: 3 },
    { code: 'appearance', lower: 3, upper: 5 },
  ],
};

test('换版后当场生效：在库不合格不得出库', t => {
  const folder = mkdtempSync(join(tmpdir(), 'rules-small-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'desk.json');
  const day1 = new Desk(new Register(file, () => sampleAt(clock('2026-12-09'))), clock('2026-12-09'));
  const issued = day1.decide('G-101', { actor: 'han', request: 'a', outcome: 'released',
    expectedVersion: 0, fingerprint: day1.inspection('G-101').inspection.fingerprint, note: '旧版' });
  assert.equal(issued.decision.rule.version, 0);
  const day2 = new Desk(new Register(file), clock('2026-12-10'));
  day2.registerRule({ ...rule, request: 'r' });
  const view = day2.inspection('G-101');
  assert.equal(view.inspection.rule.version, 1);
  assert.equal(view.inspection.items.filter(row => row.code === 'metals').every(row => row.limits.upper === 5), true);
  assert.equal(view.inspection.items.find(row => row.code === 'metals' && row.lot === 'CT-21').result, 'failed');
  assert.equal(view.release.status, 'recheck');
  assert.equal(view.inventory.available, 0);
  assert.deepEqual(day2.certificate('G-101', 1), day1.certificate('G-101', 1));
});

test('制度条目缺失或限值无效时拒绝登记', t => {
  const folder = mkdtempSync(join(tmpdir(), 'rules-small-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const desk = new Desk(new Register(join(folder, 'desk.json'), () => sampleAt(clock('2026-12-09'))), clock('2026-12-09'));
  assert.throws(() => desk.registerRule({ ...rule, styles: ['hat'], request: 'r' }), { code: 'style' });
  assert.throws(() => desk.registerRule({ ...rule, items: [{ code: 'ghost', upper: 3 }], request: 'r' }), { code: 'check' });
  assert.throws(() => desk.registerRule({ ...rule, effective: '2026-13-10', request: 'r' }), { code: 'date' });
  assert.equal(desk.rules().rules.length, 0);
});
