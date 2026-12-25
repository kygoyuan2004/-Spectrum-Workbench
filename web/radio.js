'use strict';

const radio = {view: 'upload', runs: [], run: null, output: null, row: null, starting: false,
  active: false, revision: 0, loading: false, sampleKey: '', imageURL: null, blob: null,
  blindURL: null, blindKey: '', blindLoaded: false, blindSaving: false};
const radioStateNames = {starting: '启动中', running: '进行中', completed: '完成', partial: '部分完成', failed: '失败'};
const radioFields = {activity: '时域连续或突发', width: '相对占用带宽', motion: '频率随时间移动'};
const blindFields = {temporal: radioFields.activity, bandwidth: radioFields.width,
  motion: radioFields.motion, unsupported: '包含无依据断言'};
const activeStates = new Set(['starting', 'running']);
const terminalStates = new Set(['completed', 'partial', 'failed']);
const radioRoot = '/api/radio/runs';
const runPath = id => radioRoot + '/' + encodeURIComponent(id);
const postJSON = value => ({method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(value)});

function pickOptions(select, choices, selected) {
  const signature = JSON.stringify(choices);
  if (select.dataset.options !== signature) {
    select.replaceChildren(...choices.map(([value, text]) => {
      const node = element('option', text); node.value = value; return node;
    }));
    select.dataset.options = signature;
  }
  if (choices.some(([key]) => key === selected)) select.value = selected;
  return select.value;
}
function clearRadioImage(blind = false) {
  const property = blind ? 'blindURL' : 'imageURL';
  if (radio[property]) URL.revokeObjectURL(radio[property]);
  radio[property] = null;
  const img = $(blind ? 'blind-img' : 'radio-img');
  img.removeAttribute('src'); img.hidden = true;
  if (!blind) { radio.blob = null; $('radio-transfer').disabled = true; }
}
async function radioImage(path) {
  const response = await fetch(path, {headers: {'X-Token': token}});
  if (!response.ok || !response.headers.get('Content-Type')?.startsWith('image/png')) {
    throw new RequestError('无法读取该样本的频谱图。', response.status);
  }
  return response.blob();
}
function visibleError(exc) {
  if (radio.view === 'blind') $('blind-status').textContent = exc.message;
  else $('radio-action-note').textContent = exc.message;
  if (exc.code === 401) error(exc);
}
function setRadioButtons() {
  const disabled = !state.ready || state.mock || radio.starting || radio.active || !radio.loadedRuns;
  for (const id of ['radio-single', 'radio-matrix', 'radio-profile', 'radio-snr']) $(id).disabled = disabled;
  if (state.mock) $('radio-action-note').textContent = '演示服务仅支持查看已保存的结果。';
  else if (!state.ready) $('radio-action-note').textContent = '连接真实后端后即可收发。';
}
async function selectView(view) {
  if (!['upload', 'radio', 'blind', 'anomaly'].includes(view)) view = 'upload';
  radio.view = view; radio.revision++; radio.loadedRuns = false;
  radio.sampleKey = ''; radio.blindKey = ''; radio.blindLoaded = false;
  clearRadioImage(); clearRadioImage(true);
  if (view === 'blind') {
    // Do not keep a previous operator's results in the DOM of the blinded view.
    radio.output = null; radio.row = null;
    $('radio-facts').replaceChildren(); $('radio-summary').replaceChildren();
    $('radio-row').replaceChildren(); delete $('radio-row').dataset.options;
    $('radio-live').replaceChildren(); $('blind-body').hidden = true;
  }
  for (const button of $('work-views').querySelectorAll('[data-view]')) {
    const selected = button.dataset.view === view;
    button.setAttribute('aria-pressed', String(selected));
    $('view-' + button.dataset.view).hidden = !selected;
  }
  if (location.hash !== '#' + view) history.replaceState(null, '', location.pathname + location.search + '#' + view);
  window.anomalyUI.enter(view==='anomaly');
  if (view === 'radio' || view === 'blind') { setRadioButtons(); await refreshRadio(); }
}
for (const button of $('work-views').querySelectorAll('[data-view]'))
  button.addEventListener('click', () => selectView(button.dataset.view));
window.addEventListener('hashchange', () => selectView(location.hash.slice(1)));
window.addEventListener('rf-connected', () => {
  if (['radio','blind'].includes(radio.view)) refreshRadio();
});

async function refreshRadio() {
  if (!state.ready || !['radio','blind'].includes(radio.view)) return;
  const revision = radio.revision;
  try {
    const listing = await api(radioRoot + (radio.view === 'blind' ? '?blind=1' : ''));
    if (revision !== radio.revision) return;
    radio.runs = listing.runs;
    radio.loadedRuns = true;
    const blind = radio.view === 'blind';
    if (!blind) radio.active = radio.runs.some(run => activeStates.has(run.state));
    const options = radio.runs.map(run => [run.id, blind ? run.id : run.id + ' · ' + (radioStateNames[run.state] || run.state)]);
    if (!options.length) options.push(['', '尚无采集批次']);
    const select = $(blind ? 'blind-run' : 'radio-run');
    radio.run = pickOptions(select, options, radio.run);
    if (!radio.run) { if (!blind) showOutput(null); else $('blind-status').textContent = '尚无可评样本。'; }
    else if (blind) { if (!radio.blindLoaded) await loadBlind(revision); }
    else {
      const output = await api(runPath(radio.run));
      if (revision !== radio.revision) return;
      showOutput(output);
    }
    setRadioButtons();
  } catch (exc) { if (revision === radio.revision) visibleError(exc); }
}
async function pollRadio() {
  try {
    if (!document.hidden && !radio.loading && ['radio','blind'].includes(radio.view)) {
      radio.loading = true;
      // A completed reviewer stays on the waiting screen until a new answer arrives.
      if (radio.view === 'blind' && !radio.blindKey) radio.blindLoaded = false;
      await refreshRadio();
    }
  } finally { radio.loading = false; setTimeout(pollRadio, 3500); }
}
function changeRun(id) {
  radio.run = id; radio.row = null; radio.revision++; radio.sampleKey = '';
  radio.blindLoaded = false; radio.blindKey = ''; clearRadioImage(); clearRadioImage(true);
  if (radio.view === 'blind') $('blind-body').hidden = true;
  refreshRadio();
}
$('radio-run').addEventListener('change', event => changeRun(event.target.value));
$('blind-run').addEventListener('change', event => changeRun(event.target.value));

async function launchRadio(mode) {
  if (!state.ready || state.mock || radio.starting || radio.active) return;
  radio.starting = true; setRadioButtons(); $('radio-action-note').textContent = '正在创建采集批次…';
  try {
    const request = {mode};
    if (mode === 'single') {
      request.profile = $('radio-profile').value; request.signal = request.profile.split('_')[0];
      request.snr = Number($('radio-snr').value);
    }
    const result = await api(radioRoot, postJSON(request));
    radio.run = result.id; radio.revision++; radio.row = null;
    $('radio-action-note').textContent = '已提交 ' + result.id;
    await refreshRadio();
  } catch (exc) { visibleError(exc); await refreshRadio(); }
  finally { radio.starting = false; setRadioButtons(); }
}
$('radio-single').addEventListener('click', () => launchRadio('single'));
$('radio-matrix').addEventListener('click', () => launchRadio('matrix'));

function rateText(metric) {
  if (!metric || typeof metric !== 'object' || !Number.isFinite(metric.total)) return '—';
  const yes = metric.correct ?? metric.count ?? 0;
  return yes + ' / ' + metric.total + (metric.total ? ' · ' + (100 * yes / metric.total).toFixed(1) + '%' : '');
}
function interval(metric) {
  const pair = metric?.ci95;
  return Array.isArray(pair) && pair.every(Number.isFinite) ?
    pair.map(value => (100 * value).toFixed(1) + '%').join('–') : '—';
}
function table(headers, values) {
  const wrap = element('div', undefined, 'radio-table-wrap');
  const tab = element('table', undefined, 'radio-table'), head = tab.createTHead().insertRow();
  headers.forEach(name => { const cell = element('th', name); cell.scope = 'col'; head.append(cell); });
  const body = tab.createTBody();
  for (const row of values) {
    const tr = body.insertRow();
    row.forEach((value, i) => {
      const cell = element(i ? 'td' : 'th', String(value ?? '—')); if (!i) cell.scope = 'row'; tr.append(cell);
    });
  }
  wrap.append(tab); return wrap;
}
function summaryView(data) {
  const target = $('radio-summary'); target.replaceChildren();
  const clf = data.summary?.classification;
  if (clf) {
    target.append(element('h3', '制式识别'));
    const rows = [['有效实收图', rateText(clf.conditional), interval(clf.conditional)],
                  ['全部计划采集', rateText(clf.end_to_end), interval(clf.end_to_end)]];
    for (const [name, item] of Object.entries(clf.by_class || {}))
      rows.push([name.toUpperCase(), rateText(item.conditional || item), interval(item.conditional || item)]);
    for (const [name, item] of Object.entries(clf.by_level || {}))
      rows.push(['目标 ' + name + ' dB', rateText(item.conditional || item), interval(item.conditional || item)]);
    target.append(table(['统计范围', '正确 / 分母', '95% 区间'], rows));
    if (clf.confusion && clf.columns?.length) {
      target.append(element('h3', '分类去向'), table(['实际 ↓ / 预测 →', ...clf.columns],
        Object.entries(clf.confusion).map(([truth, values]) => [truth, ...clf.columns.map((name, i) =>
          (Array.isArray(values) ? values[i] : values[name]) ?? 0)])));
    }
  }
  const desc = data.summary?.description;
  if (desc) {
    target.append(element('h3', '描述与 IQ 测量对照'));
    const entries = Object.entries(desc.fields || {}).map(([key, value]) => [radioFields[key] || key, rateText(value.auto_scored || value)]);
    entries.push(['三项全对', rateText(desc.all_three?.auto_scored || desc.all_three)]);
    target.append(table(['描述项', '正确 / 分母'], entries));
    if (desc.unsupported_flags != null) target.append(element('p', '含具体参数的待核对回答：' +
      (typeof desc.unsupported_flags === 'object' ? rateText(desc.unsupported_flags) : desc.unsupported_flags), 'muted'));
  }
  const pairs = Object.values(data.paired_reviews || {});
  target.append(element('h3', '人工盲评'), element('p', 'A 已评 ' + (data.review_counts?.A || 0) +
    ' 张 · B 已评 ' + (data.review_counts?.B || 0) + ' 张 · 双评 ' + pairs.length + ' 张', 'muted'));
  if (pairs.length) {
    target.append(table(['判断项', '两人一致', '意见不同'], Object.entries(blindFields).map(([name, label]) => {
      const same = pairs.filter(({A, B}) => A[name] === B[name]).length;
      return [label, same, pairs.length - same];
    })));
  }
}
function showOutput(data) {
  radio.output = data;
  const status = data?.status || {}, live = $('radio-live');
  live.replaceChildren(); $('radio-export').disabled = !data;
  if (!data) {
    $('radio-sample').hidden = true; $('radio-summary').replaceChildren(); clearRadioImage(); return;
  }
  const phase = status.phase ? ' · ' + status.phase : '';
  live.append(element('strong', (radioStateNames[status.state] || status.state) + phase));
  const progress = element('progress'); progress.max = status.planned || 1; progress.value = status.analyzed || 0;
  progress.setAttribute('aria-label', '已分析样本数');
  live.append(progress, element('p', '计划 ' + (status.planned ?? '—') + ' · 已采 ' + (status.captured ?? 0) +
    ' · 已分析 ' + (status.analyzed ?? 0), 'muted'));
  if (status.current) live.append(element('p', typeof status.current === 'string' ? status.current : JSON.stringify(status.current), 'muted'));
  if (status.error) live.append(element('p', String(status.error), 'warning'));
  summaryView(data);
  $('radio-sample').hidden = !data.rows?.length;
  if (data.rows?.length) {
    const choices = data.rows.map((row, i) => [String(row.id), (i + 1) + ' · ' +
      (row.truth || '未知') + ' → ' + (row.prediction || '待处理') + (Number.isFinite(row.snr_db) ? ' · ' + row.snr_db.toFixed(1) + ' dB' : '')]);
    radio.row = pickOptions($('radio-row'), choices, radio.row);
    renderRow();
  } else { radio.sampleKey = ''; clearRadioImage(); }
}
function appendFact(div, title, value) {
  if (value == null || value === '') return;
  div.append(element('strong', title), element('p', typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)));
}
async function renderRow() {
  const row = radio.output?.rows.find(item => item.id === radio.row);
  if (!row) return;
  const facts = $('radio-facts'); facts.replaceChildren();
  appendFact(facts, '真实制式 / 模型分类', (row.truth || '—') + ' / ' + (row.prediction || '—'));
  appendFact(facts, '实测信噪比', Number.isFinite(row.snr_db) ? row.snr_db.toFixed(1) + ' dB' : null);
  appendFact(facts, '模型描述', row.description || '尚无描述');
  if (row.score?.fields) {
    const words = {correct: '正确', incorrect: '错误', unclear: '无法判定', unscorable: '不可评分', missing: '未回答'};
    const results = Object.entries(row.score.fields).map(([key, value]) =>
      [radioFields[key] || key, value.truth ?? '—', value.answer ?? '—', words[value.status] || value.status]);
    facts.append(table(['项目', 'IQ 参考', '模型', '评分'], results));
  }
  appendFact(facts, '采集质量', row.quality);
  appendFact(facts, '发送配置 / 目标信噪比', row.profile ? row.profile + ' / ' + row.level + ' dB' : null);
  appendFact(facts, '异常', row.error);
  const key = radio.run + '/' + row.id + '/' + (row.image || '');
  if (radio.sampleKey === key) return;
  radio.sampleKey = key; clearRadioImage();
  if (!row.image) return;
  try {
    const blob = await radioImage(runPath(radio.run) + '/image/' + encodeURIComponent(row.id));
    if (radio.sampleKey !== key || radio.view !== 'radio') return;
    radio.imageURL = URL.createObjectURL(blob); radio.blob = blob;
    $('radio-img').src = radio.imageURL; $('radio-img').hidden = false; $('radio-transfer').disabled = false;
  } catch (exc) { if (radio.sampleKey === key) { radio.sampleKey = ''; visibleError(exc); } }
}
$('radio-row').addEventListener('change', () => { radio.row = $('radio-row').value; renderRow(); });
$('radio-transfer').addEventListener('click', () => {
  if (!radio.blob || state.busy) return;
  const file = new File([radio.blob], 'rx-' + radio.row + '.png', {type: 'image/png'});
  addFiles([file]); selectView('upload');
});
$('radio-export').addEventListener('click', () => {
  if (!radio.output) return;
  const file = new Blob([JSON.stringify(radio.output, null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(file), link = element('a');
  link.href = url; link.download = radio.run + '.json'; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

for (const [name, title] of Object.entries(blindFields)) {
  const wrap = element('div', undefined, 'radio-field'), label = element('label', title), select = element('select');
  label.htmlFor = select.id = 'blind-' + name; select.required = true;
  const options = name === 'unsupported' ? [['yes', '有'], ['no', '无']] : [['correct', '正确'], ['incorrect', '错误']];
  pickOptions(select, [['', '请选择'], ...options, ['unclear', '图上无法判断']], '');
  wrap.append(label, select); $('blind-fields').append(wrap);
}
$('blind-reviewer').value = sessionStorage.getItem('rf-blind-reviewer') || '';
$('blind-reviewer').addEventListener('change', () => {
  sessionStorage.setItem('rf-blind-reviewer', $('blind-reviewer').value);
  changeRun(radio.run);
});
async function loadBlind(revision) {
  const reviewer = $('blind-reviewer').value;
  if (!reviewer) { $('blind-status').textContent = '请选择你的评审代号。'; return; }
  const base = runPath(radio.run);
  const result = await api(base + '/blind?reviewer=' + reviewer);
  if (revision !== radio.revision || radio.blindSaving) return;
  radio.blindLoaded = true;
  $('blind-status').textContent = '可评 ' + result.total + ' 张 · 本人已评 ' + result.done + ' 张' +
    (!result.sample ? ' · 当前没有待评样本。' : '');
  if (!result.sample) { radio.blindKey = ''; $('blind-body').hidden = true; clearRadioImage(true); return; }
  if (radio.blindKey === result.sample.key) return;
  radio.blindKey = result.sample.key;
  $('blind-body').hidden = true; clearRadioImage(true);
  try {
    const blob = await radioImage(base + '/blind/image/' + encodeURIComponent(result.sample.key));
    if (revision !== radio.revision || radio.blindKey !== result.sample.key) return;
    radio.blindURL = URL.createObjectURL(blob); $('blind-img').src = radio.blindURL; $('blind-img').hidden = false;
    const m = result.sample.measurements || {};
    const percent = x => Number.isFinite(x) ? (100*x).toFixed(1)+'%' : '未分辨';
    $('blind-measurements').textContent = '活动时间占比 ' + percent(m.active_fraction) +
      ' · 占用频宽比例 ' + percent(m.occupied_fraction) + ' · 频带中心变化占整幅频宽 ' + percent(m.center_span_fraction);
    $('blind-answer').textContent = result.sample.description; $('blind-body').hidden = false;
    $('blind-form').reset();
  } catch (exc) { radio.blindKey = ''; radio.blindLoaded = false; throw exc; }
}
$('blind-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!radio.blindKey || radio.blindSaving) return;
  const ratings = Object.fromEntries(Object.keys(blindFields).map(field => [field, $('blind-' + field).value]));
  const revision = radio.revision;
  radio.blindSaving = true; $('blind-submit').disabled = true;
  try {
    await api(runPath(radio.run) + '/reviews', postJSON({reviewer: $('blind-reviewer').value, key: radio.blindKey, ratings}));
    if (revision === radio.revision) {
      radio.blindKey = ''; radio.blindLoaded = false; $('blind-body').hidden = true; clearRadioImage(true);
    }
  } catch (exc) { visibleError(exc); }
  finally { radio.blindSaving = false; $('blind-submit').disabled = false; }
  if (revision === radio.revision && !radio.blindKey) await refreshRadio();
});
selectView(location.hash.slice(1) || 'upload'); setTimeout(pollRadio, 3500);
