import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDesk } from '../launch.js';
import { browserProcess, instrument } from './measure.js';
import { bundle } from './bundle.js';

async function journey(browser, mode, folder, dist) {
  const station = await openDesk({ port: 0, file: join(folder, mode + '.json'), dist,
    clock: () => '2026-12-09T02:00:00.000Z' });
  const monitor = await instrument(browser);
  const { page, ready, measure } = monitor;
  const phases = {};
  try {
    await page.goto(station.origin + '/?mode=' + mode);
    await ready('queue');
    assert.equal(await page.locator('tbody tr').count(), 3);
    phases.queue = await measure();
    assert.equal(phases.queue.viewportOverflow, false);
    await page.getByRole('link', { name: 'G-101', exact: true }).click();
    await ready('inspection');
    phases.inspection = await measure();
    assert.equal(await page.locator('.summary .passed').count(), 1);
    await page.getByRole('textbox', { name: '处置说明' }).fill('初检合格');
    await page.getByRole('button', { name: '签发处置单' }).click();
    await page.getByText('v1', { exact: true }).waitFor();
    await ready('inspection');
    await page.getByRole('link', { name: '库存', exact: true }).click();
    await ready('stock');
    await page.getByRole('textbox', { name: '交接单' }).fill('SH-01');
    await page.getByRole('textbox', { name: '交接方' }).fill('模拟验收门店');
    await page.getByRole('spinbutton', { name: '出库数量' }).fill('20');
    await page.getByRole('button', { name: '确认出库' }).click();
    await page.getByText('SH-01', { exact: true }).waitFor();
    await ready('stock');
    phases.stock = await measure();
    await page.getByRole('link', { name: '返回检验' }).click();
    await ready('inspection');
    const materialRow = page.locator('tbody tr').filter({ hasText: 'CT-21' }).filter({ hasText: '重金属' });
    await materialRow.getByRole('link', { name: '收录更正' }).click();
    await ready('report');
    await page.getByRole('spinbutton', { name: '实测值' }).fill('11');
    await page.getByRole('textbox', { name: '检验说明' }).fill('模拟更正超演示限值');
    await page.getByRole('button', { name: '收录报告' }).click();
    await page.getByText(/已收录 · 涉及/).waitFor();
    await page.getByRole('link', { name: '返回检验' }).click();
    await ready('inspection');
    assert.equal(await page.locator('.summary .recheck').count(), 1);
    assert.equal(await page.locator('.summary .failed').count(), 1);
    await page.getByRole('textbox', { name: '处置说明' }).fill('更正后暂扣');
    await page.getByRole('button', { name: '签发处置单' }).click();
    await page.getByText('v2', { exact: true }).waitFor();
    await ready('inspection');
    await page.getByRole('button', { name: '对照最新两版' }).click();
    await page.getByRole('heading', { name: '处置 v1 → v2' }).waitFor();
    phases.history = await measure();
    await page.getByRole('link', { name: '返回总览' }).click();
    await ready('queue');
    await page.getByRole('textbox', { name: '物料批号' }).fill('CT-21');
    await page.getByRole('button', { name: '追查' }).click();
    await ready('trace');
    await page.getByText('SH-01', { exact: true }).waitFor();
    phases.trace = await measure();
    const result = await page.evaluate(async () => {
      const read = async path => (await fetch(path)).json();
      const [first, current, trace, dashboard] = await Promise.all([
        read('/api/batches/G-101/certificate?version=1'),
        read('/api/batches/G-101'), read('/api/trace/CT-21'), read('/api/dashboard'),
      ]);
      return {
        certificate: first, current: current.release.status, available: current.inventory.available,
        trace: trace.totals, dashboard,
      };
    });
    assert.equal(result.certificate.outcome, 'released');
    assert.equal(result.current, 'held');
    assert.equal(result.available, 0);
    assert.equal(result.trace.shipped, 20);
    assert.equal(result.trace.remaining, 180);
    assert.equal(result.trace.available, 0);
    assert.equal(monitor.errors.length, 0);
    return { mode, phases, result };
  } finally {
    await monitor.context.close();
    await new Promise(resolve => station.service.close(resolve));
  }
}

async function rulesJourney(browser, folder, dist) {
  const day1 = await openDesk({ port: 0, file: join(folder, 'rules.json'), dist,
    clock: () => '2026-12-09T02:00:00.000Z' });
  const monitor = await instrument(browser);
  const { page, ready, measure } = monitor;
  const phases = {};
  try {
    await page.goto(day1.origin + '/?');
    await ready('queue');
    const stock = await page.evaluate(() => fetch('/api/batches/G-101/stock').then(row => row.json()));
    const detail = await page.evaluate(() => fetch('/api/batches/G-101').then(row => row.json()));
    const post = async (station, path, body) => page.evaluate(async ([path, body]) => {
      const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }, [path, body]);
    const signed = await post(day1, '/api/batches/G-101/decision', {
      actor: 'han', request: 'sign-old', outcome: 'released', expectedVersion: 0,
      fingerprint: detail.inspection.fingerprint, note: '旧制度正式放行',
    });
    assert.equal(signed.status, 200);
    const signedStock = await page.evaluate(() => fetch('/api/batches/G-101/stock').then(row => row.json()));
    const sent = await post(day1, '/api/batches/G-101/ship', {
      actor: 'lin', request: 'ship-old', expectedRemaining: signedStock.remaining,
      decision: signedStock.decision, fingerprint: signedStock.fingerprint,
      reference: 'SH-OLD', destination: '模拟门店', quantity: 40,
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.move.rule, 0);
    const oldCertificate = await page.evaluate(() =>
      fetch('/api/batches/G-101/certificate?version=1').then(row => row.json()));
    await new Promise(resolve => day1.service.close(resolve));

    const day2 = await openDesk({ port: 0, file: join(folder, 'rules.json'), dist,
      clock: () => '2026-12-10T02:00:00.000Z' });
    try {
      await page.goto(day2.origin + '/?view=rules');
      await ready('rules');
      phases.rules = await measure();
      assert.equal(phases.rules.viewportOverflow, false);
      assert.ok(phases.rules.scriptBytes <= 16384,
        '冷开制度页脚本合计 ' + phases.rules.scriptBytes + ' 超过 16 KiB');
      await page.getByRole('textbox', { name: '适用范围' }).fill('连体衣换版');
      // Only the metals limit changes and the attachment check is added; the
      // rest is carried forward from the version in force before this date.
      await page.getByRole('spinbutton', { name: '上限 metals' }).fill('5');
      await page.getByRole('checkbox', { name: '启用 attach' }).check();
      await page.getByRole('spinbutton', { name: '下限 attach' }).fill('3');
      await page.getByRole('spinbutton', { name: '上限 attach' }).fill('5');
      await page.getByRole('button', { name: '登记制度版本' }).click();
      await page.getByRole('heading', { name: '已登记制度版本' }).waitFor();
      await page.getByRole('cell', { name: 'v1', exact: true }).last().waitFor();
      await page.goto(day2.origin + '/?view=inspection&id=G-101');
      await ready('inspection');
      phases.inspection = await measure();
      assert.ok(phases.inspection.scriptBytes <= 16384,
        '冷开普通成衣批检验页脚本合计 ' + phases.inspection.scriptBytes + ' 超过 16 KiB');
      assert.equal(phases.inspection.viewportOverflow, false);
      // The old 8 mg/kg metals reports are now outside the 5 mg/kg rule,
      // and the new attachment check has never been reported.
      assert.equal(await page.locator('.summary .recheck').count(), 1);
      assert.equal(await page.locator('.summary .failed').count(), 1);
      assert.equal(await page.locator('section.panel', { hasText: '需要补办的项目' })
        .locator('tbody tr').count(), 3);
      const current = await page.evaluate(() => fetch('/api/batches/G-101').then(row => row.json()));
      assert.deepEqual([current.release.status, current.inventory.available, current.inventory.shipped],
        ['recheck', 0, 40]);
      const kept = await page.evaluate(() =>
        fetch('/api/batches/G-101/certificate?version=1').then(row => row.json()));
      assert.deepEqual(kept, oldCertificate);
      const again = await page.evaluate(() => fetch('/api/batches/G-101/stock').then(row => row.json()));
      const blocked = async body => page.evaluate(async body => {
        const response = await fetch('/api/batches/G-101/ship', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
      }, body);
      const refused = await blocked({ actor: 'lin', request: 'ship-new', expectedRemaining: again.remaining,
        decision: again.decision, fingerprint: again.fingerprint, reference: 'SH-NEW',
        destination: '模拟门店', quantity: 20 });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'not-released');
      const replay = await blocked({ actor: 'lin', request: 'ship-old',
        expectedRemaining: signedStock.remaining, decision: signedStock.decision,
        fingerprint: signedStock.fingerprint, reference: 'SH-OLD',
        destination: '模拟门店', quantity: 40 });
      assert.equal(replay.status, 200);
      assert.equal(replay.body.replayed, true);
      assert.deepEqual(replay.body.move, sent.body.move);
      const report = async body => page.evaluate(async body => {
        const response = await fetch('/api/reports', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
      }, body);
      const base = { actor: 'wei', code: 'metals', method: 'SIM-MET', unit: 'mg/kg',
        document: 'LAB-RETEST-CT-21', laboratory: '合成实验室', tested: '2026-12-10', note: '补检' };
      assert.equal((await report({ ...base, request: 'retest-1', target: 'material', lot: 'CT-21',
        revision: 2, value: 4.5 })).status, 200);
      assert.equal((await report({ ...base, request: 'retest-2', target: 'material', lot: 'SN-17',
        revision: 2, value: 4.5, document: 'LAB-RETEST-SN-17' })).status, 200);
      const attach = await report({ actor: 'wei', request: 'attach-1', target: 'garment', lot: 'G-101',
        code: 'attach', method: 'SIM-ATT', unit: 'grade', revision: 1, value: 4,
        document: 'LAB-ATT-G-101', laboratory: '合成实验室', tested: '2026-12-10', note: '附件补检' });
      assert.equal(attach.status, 200);
      await page.reload();
      await ready('inspection');
      assert.equal(await page.locator('.summary .passed').count(), 1);
      await page.getByRole('textbox', { name: '处置说明' }).fill('换版后补检合格');
      await page.getByRole('button', { name: '签发处置单' }).click();
      await page.getByText('v2', { exact: true }).waitFor();
      await ready('inspection');
      const readyStock = await page.evaluate(() => fetch('/api/batches/G-101/stock').then(row => row.json()));
      assert.equal(readyStock.available, 80);
      assert.equal(readyStock.release, 'released');
      assert.equal(readyStock.rule.version, 1);
      await page.getByRole('link', { name: '库存', exact: true }).click();
      await ready('stock');
      await page.evaluate(() => fetch('/api/batches/G-201/stock').then(row => row.json())).then(row => {
        assert.equal(row.rule.version, 0, 'jacket outside the romper scope keeps the default rubric');
      });
      assert.equal(monitor.errors.length, 0);
      return { phases, old: kept, current: readyStock,
        shipped: sent.body.move, certificateUnchanged: true };
    } finally {
      await new Promise(resolve => day2.service.close(resolve));
    }
  } finally {
    await monitor.context.close();
  }
}

const temp = await mkdtemp(join(tmpdir(), 'quality-chromium-'));
let browser;
try {
  const dist = join(temp, 'dist');
  const manifest = await bundle(dist);
  browser = await browserProcess();
  const split = await journey(browser, 'default', temp, dist);
  const full = await journey(browser, 'full', temp, dist);
  const rules = await rulesJourney(browser, temp, dist);
  assert.deepEqual(split.result, full.result);
  assert.ok(split.phases.queue.scriptBytes < full.phases.queue.scriptBytes * 0.6,
    '首屏脚本须显著少于完整构建');
  assert.ok(split.phases.history.scriptBytes > split.phases.queue.scriptBytes,
    '实际查证时加载更多脚本');
  for (const run of [split, full]) {
    for (const phase of Object.values(run.phases)) {
      assert.equal(phase.viewportOverflow, false);
      assert.ok(phase.scriptBytes > 0);
    }
  }
  assert.ok(split.phases.inspection.scriptBytes <= 16384,
    '默认入口冷开检验页脚本 ' + split.phases.inspection.scriptBytes + ' 超过 16 KiB');
  assert.ok(rules.phases.inspection.scriptBytes <= 16384,
    '换版后冷开检验页脚本 ' + rules.phases.inspection.scriptBytes + ' 超过 16 KiB');
  for (const phase of Object.values(rules.phases)) {
    assert.equal(phase.viewportOverflow, false);
  }
  console.log(JSON.stringify({ browser: browser.version(), viewport: 400,
    downloadBytesPerSec: 81920, defaultEntryBudgetBytes: 16384,
    split: split.phases, full: full.phases, rules: rules.phases,
    reductions: 1 - split.phases.queue.scriptBytes / full.phases.queue.scriptBytes,
    outcome: { releasedOriginal: split.result.certificate.outcome, current: split.result.current,
      trace: split.result.trace, equivalent: true,
      ruleTransition: { shipped: rules.shipped, certificateUnchanged: rules.certificateUnchanged,
        afterRule: rules.current.rule.version, availableAfterRetest: rules.current.available } },
  }, null, 2));
} finally {
  if (browser) await browser.close();
  await rm(temp, { recursive: true, force: true });
}
