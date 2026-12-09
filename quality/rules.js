import { checks, date, ensure, getCheck, getStyle, styles, obligations, text } from './catalog.js';

// A rule set is synthetic. Each version applies from its effective date for
// the listed styles; for one style the latest effective date wins. Limits and
// the item list are frozen into each decision so already-issued documents keep
// their original basis. Versions are numbered once and never renumbered, so a
// later registration cannot rewrite the version a decision already cites.
export function dayOf(timestamp) {
  return String(timestamp).slice(0, 10);
}

export function dayBefore(day) {
  const stamp = new Date(day + 'T00:00:00Z');
  stamp.setUTCDate(stamp.getUTCDate() - 1);
  return stamp.toISOString().slice(0, 10);
}

export function ruleOn(data, style, day) {
  let found = null;
  for (const rule of data.rules ?? []) {
    if (!rule.styles.includes(style) || rule.effective > day) continue;
    if (!found || rule.effective > found.effective) found = rule;
  }
  return found;
}

export function defaultItems(styleId) {
  const style = getStyle(styleId);
  const codes = new Set(style.checks);
  for (const component of style.components) for (const code of component.checks) codes.add(code);
  return [...codes].map(code => {
    const spec = checks[code];
    return { code, title: spec.title, unit: spec.unit, method: spec.method,
      lower: spec.lower ?? null, upper: spec.upper ?? null };
  });
}

function priorItems(data, style, effective) {
  const previous = ruleOn(data, style, dayBefore(effective));
  return previous ? previous.items : defaultItems(style);
}

export function normalizeRule(data, body) {
  const effective = date(body.effective, '生效日');
  const scope = text(body.scope, '适用范围', 80);
  ensure(Array.isArray(body.styles) && body.styles.length > 0 && body.styles.length <= 8,
    'styles', '适用范围须包含款式');
  const stylesList = [...new Set(body.styles.map(item => text(item, '款式', 64)))];
  ensure(stylesList.length === body.styles.length, 'styles', '适用款式重复');
  for (const style of stylesList) getStyle(style);
  ensure(Array.isArray(body.items) && body.items.length > 0 && body.items.length <= 24,
    'items', '制度须包含检验项目');
  const seen = new Set();
  const items = body.items.map(item => {
    ensure(item && typeof item === 'object', 'item', '检验项目资料无效');
    const code = item.code;
    const spec = getCheck(code);
    ensure(!seen.has(code), 'item-code', '同一制度内检验项目重复');
    seen.add(code);
    const limits = {};
    const scale = 10 ** spec.digits;
    for (const key of ['lower', 'upper']) {
      const raw = item[key];
      if (raw === undefined || raw === null) continue;
      ensure(typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) <= 1e6
        && Math.abs(raw * scale - Math.round(raw * scale)) < 1e-7,
      'limit', spec.title + ' 的限值精度无效');
      ensure(code === 'shrink' || raw >= 0, 'limit', spec.title + ' 的限值不能为负');
      ensure(code !== 'appearance' || raw <= 5, 'limit', spec.title + ' 的限值超出等级范围');
      limits[key] = raw;
    }
    return { code, title: spec.title, unit: spec.unit, method: spec.method,
      lower: limits.lower ?? null, upper: limits.upper ?? null };
  });
  // A bound left empty is carried over from the version in force before the
  // effective date. When several styles are registered together their prior
  // values must agree, otherwise the bound has to be stated explicitly.
  for (const item of items) {
    if (item.lower !== null && item.upper !== null) continue;
    const priors = stylesList.map(style => priorItems(data, style, effective)
      .find(row => row.code === item.code));
    ensure(priors.every(Boolean), 'limit', item.title + ' 无法沿用上一版限值，须明确填写');
    for (const key of ['lower', 'upper']) {
      if (item[key] !== null) continue;
      const values = priors.map(prior => prior[key]);
      ensure(values.every(value => value === values[0]), 'limit',
        item.title + ' 在各适用款式的上一版限值不同，须明确填写');
      item[key] = values[0];
    }
    ensure(item.lower !== null || item.upper !== null, 'limit',
      item.title + ' 至少须规定一个限值');
  }
  return { effective, scope, styles: stylesList, items,
    note: body.note === undefined || body.note === null || body.note === ''
      ? '制度版本 ' + effective + '（' + scope + '）' : text(body.note, '制度说明', 240) };
}

// Later versions carry the earlier limits for the same style forward unless
// the new registration states a limit explicitly; items not mentioned at all
// are no longer required from that date.
export function carryForward(data, rule) {
  const previous = ruleOn(data, rule.styles[0], dayBefore(rule.effective));
  if (!previous) return rule;
  const current = new Map(rule.items.map(item => [item.code, item]));
  rule.items = previous.items.map(item => current.get(item.code) ?? { ...item });
  for (const code of current.keys()) {
    if (!previous.items.some(item => item.code === code)) rule.items.push(current.get(code));
  }
  return rule;
}

export function registerRule(data, rule, actor, timestamp) {
  ensure(Array.isArray(data.rules), 'snapshot', '档案缺少制度栏目', 500);
  ensure(!data.rules.some(row => row.effective === rule.effective
    && row.styles.some(style => rule.styles.includes(style))),
    'rule-exists', '同一生效日已有适用于该款式的制度版本', 409);
  const record = {
    version: data.rules.reduce((top, row) => Math.max(top, row.version), 0) + 1,
    effective: rule.effective, scope: rule.scope, styles: structuredClone(rule.styles),
    items: structuredClone(carryForward(data, rule).items),
    note: rule.note, actor, recordedAt: timestamp,
  };
  data.rules.push(record);
  data.rules.sort((a, b) => a.effective.localeCompare(b.effective) || a.version - b.version);
  return record;
}

function itemOf(rule, code) {
  return rule?.items.find(item => item.code === code) ?? null;
}

function requirement(item, need, rule) {
  return { target: need.target, lot: need.lot, role: need.role, code: item.code,
    title: item.title, unit: item.unit, method: item.method,
    limits: { lower: item.lower, upper: item.upper }, ruleVersion: rule.version };
}

function defaultRequirement(need, ruleVersion) {
  const spec = checks[need.code];
  return { ...need, title: spec.title, unit: spec.unit, method: spec.method,
    limits: { lower: spec.lower ?? null, upper: spec.upper ?? null }, ruleVersion };
}

// Required items for a batch under the rule in force on the given day. Without
// a registered rule the synthetic catalog defaults apply unchanged. Material
// slots follow the style, so a rule cannot invent a material sample; a
// garment-level addition applies to every batch of the style.
export function obligationsFor(data, batch, day = dayOf(new Date().toISOString())) {
  const rule = ruleOn(data, batch.style, day);
  const base = obligations(batch);
  if (!rule) return base.map(need => defaultRequirement(need, 0));
  const style = getStyle(batch.style);
  const requirements = [];
  for (const part of batch.parts) {
    const component = style.components.find(row => row.role === part.role);
    for (const code of component.checks) {
      const item = itemOf(rule, code);
      if (item) requirements.push(requirement(item,
        { target: 'material', lot: part.lot, role: part.role }, rule));
    }
  }
  for (const code of style.checks) {
    const item = itemOf(rule, code);
    if (item) requirements.push(requirement(item,
      { target: 'garment', lot: batch.id, role: 'finished' }, rule));
  }
  for (const item of rule.items) {
    if (checks[item.code].scope !== 'garment' || style.checks.includes(item.code)) continue;
    requirements.push(requirement(item,
      { target: 'garment', lot: batch.id, role: 'finished' }, rule));
  }
  return requirements;
}

export function ruleSummary(rule, style) {
  if (!rule) {
    return { version: 0, effective: null, recordedAt: null, scope: '模拟目录默认项目',
      styles: [], items: style ? defaultItems(style) : [] };
  }
  return structuredClone({ version: rule.version, effective: rule.effective,
    recordedAt: rule.recordedAt ?? null, scope: rule.scope,
    styles: rule.styles, items: rule.items });
}

export function activeRules(data, day) {
  const result = {};
  for (const style of Object.keys(styles)) result[style] = ruleSummary(ruleOn(data, style, day), style);
  return result;
}

export function rulesView(data, day) {
  const rules = (data.rules ?? []).slice()
    .sort((a, b) => b.effective.localeCompare(a.effective) || b.version - a.version)
    .map(rule => structuredClone(rule));
  return { day, active: activeRules(data, day), rules };
}
