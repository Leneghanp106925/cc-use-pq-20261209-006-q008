import { el, field, input, panel, select, table, submit, errorBox, details } from './widgets.js';
import { action, request } from './router.js';

const codeChoices = [
  ['metals', '重金属'], ['softener', '增塑剂'], ['pull', '附件拉力'],
  ['shrink', '洗后尺寸'], ['appearance', '洗后外观'], ['attach', '附件检查'],
];

function limitText(item) {
  const bounds = [];
  if (item.lower !== null && item.lower !== undefined) bounds.push('下限 ' + item.lower);
  if (item.upper !== null && item.upper !== undefined) bounds.push('上限 ' + item.upper);
  return bounds.join(' / ') + ' ' + item.unit;
}

function activeTable(rules) {
  const rows = Object.entries(rules.active).map(([style, rule]) => [
    style, rule.version ? 'v' + rule.version : '默认', rule.effective ?? '目录默认',
    rule.scope, rule.items.length ? rule.items.length + ' 项' : '—',
  ]);
  return panel('当天适用制度',
    el('p', { class: 'caption' }, '操作日 ' + rules.day + '；按当地日期选定版本，刚登记的未来版本不会提前生效。'),
    table(['款式', '版本', '生效日', '范围', '项目数'], rows));
}

function ruleTable(rules) {
  const rows = rules.rules.map(rule => [
    'v' + rule.version, rule.effective, rule.scope, rule.styles.join('、'),
    rule.items.map(item => item.title + ' ' + limitText(item)).join('；'),
  ]);
  return panel('已登记制度版本',
    rules.rules.length
      ? table(['版本', '生效日', '范围', '款式', '限值'], rows)
      : el('p', {}, '尚未登记制度版本，按模拟目录默认项目办理。'),
  );
}

function ruleForm(context, catalog) {
  const defaults = new Map(catalog.rules.active.romper.items.map(item => [item.code, item]));
  const effective = input('生效日', { type: 'date', value: catalog.rules.day });
  const scope = input('适用范围', { maxlength: 80, placeholder: '例如 连体衣重金属与附件' });
  const style = select('适用款式', Object.entries(catalog.styles).map(([value, item]) =>
    ({ value, label: item.title })));
  const note = el('textarea', { 'aria-label': '制度说明', rows: 2, maxlength: 240 });
  const limits = new Map(codeChoices.map(([code]) => [code, {
    lower: input('下限 ' + code, { type: 'number' }),
    upper: input('上限 ' + code, { type: 'number', value: defaults.get(code)?.upper ?? '' }),
  }]));
  const use = new Map(codeChoices.map(([code]) => [code,
    el('input', { type: 'checkbox', 'aria-label': '启用 ' + code,
      checked: defaults.has(code) ? '' : null })]));
  const output = errorBox();
  const send = submit('登记制度版本', output, () => {
    const items = [];
    for (const [code] of codeChoices) {
      if (!use.get(code).checked) continue;
      const limitsRow = limits.get(code);
      const item = { code };
      if (limitsRow.lower.value !== '') item.lower = Number(limitsRow.lower.value);
      if (limitsRow.upper.value !== '') item.upper = Number(limitsRow.upper.value);
      items.push(item);
    }
    return ['/api/rules', { actor: 'han', effective: effective.value, scope: scope.value,
      styles: [style.value], items, note: note.value },
    () => context.current() && context.refresh()];
  });
  return panel('主管登记换版制度', el('p', {}, '韩工 · 放行主管'),
    field('生效日', effective), field('适用范围', scope), field('适用款式', style),
    el('fieldset', {}, el('legend', {}, '检验项目与限值（未勾选即不再要求，留空则沿用上一版）'),
      codeChoices.map(([code, title]) => el('div', { class: 'limit-row' },
        field(title + ' · ' + catalog.checks[code].unit + ' · 启用', use.get(code)),
        field('下限', limits.get(code).lower), field('上限', limits.get(code).upper))),
      el('p', { class: 'caption' }, '附件检查为新项目，原有报告无法替代；换版后可先为在库批次补检。')),
    field('制度说明', note), send, output);
}

export async function render(context) {
  const catalog = await request('/api/catalog');
  if (!context.current()) return;
  context.root.replaceChildren(
    el('div', { class: 'page-title' }, el('h2', {}, '检验制度'), action('总览', 'queue', '', context)),
    details('操作口径', [
      ['今天', catalog.rules.day],
      ['默认制度', 'Schema v1 模拟目录'],
      ['说明', '限值均为合成演示值，不作为真实合规依据'],
    ]),
    activeTable(catalog.rules),
    ruleTable(catalog.rules),
    ruleForm(context, catalog),
  );
}