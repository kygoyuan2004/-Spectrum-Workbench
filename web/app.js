'use strict';

const $ = id => document.getElementById(id);
function modelRequest(mode) { return mode === 'auto' ? {classifier:'round2'} : {}; }
const HISTORY_KEY = 'rfgpt-history-v1';
const JOB_STATES = Object.freeze({
  idle: {label: '待提交', note: '添加图片后即可提交。也可以直接询问通信知识。'},
  queued: {label: '排队中', note: '正在上传、校验图片并等待任务处理。'},
  loading: {label: '加载模型…', note: '正在加载，请稍候。'},
  inferring: {label: '推理中', note: '正在逐图处理，请稍候。'},
  done: {label: '完成', note: '本批处理完成。'},
  classified_only:{label:'仅有分类结果',note:'本轮问答未完成，可在该轮重试。'},
  interrupted:{label:'回答中断',note:'可在该轮重试。'},
  failed: {label: '失败', note: '本次未完成，请按顶部提示处理后重试。'}
});
const TRANSITIONS = Object.freeze({
  idle: ['queued'], queued: ['loading', 'done', 'failed','classified_only','interrupted'],
  loading: ['inferring', 'done', 'failed'], inferring: ['done', 'failed'],
  done: ['queued'], failed: ['queued'], classified_only:['queued'], interrupted:['queued']
});
const ERRORS = Object.freeze({
  400: {title: '请求不合法（400）', action: '请检查图片、任务模式和问题后重新提交。'},
  401: {title: '访问口令无效（401）', action: '请输入管理员提供的口令，再重新连接。'},
  413: {title: '图片或批次过大（413）', action: '请将单张图片缩至 20MB 以内、整批缩至 64MB 以内。'},
  429: {title: '队列已满（429）', action: '请等待 30 秒后重新提交。'},
  504: {title: '处理超时（504）', action: '请稍后重试，持续失败时联系管理员。'},
  502: {title: '模型处理失败', action: '请重试，持续失败时联系管理员查看请求日志。'},
  500: {title: '服务暂时异常', action: '请稍后重试，并向管理员提供请求编号。'},
  parse: {title: '结果解析失败', action: '请重新提交；若再次失败，请联系管理员检查接口返回。'},
  storage: {title: '历史保存失败', action: '结果仍可导出；请允许浏览器本地存储或清理历史后重试。'},
  network: {title: '请求失败', action: '请检查网络和服务状态后重试。'}
});
const NUMBER_MARKS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'];
const state = {files: [], modes: [], mode: 'auto', ready: false, busy: false,
  active: null, history: [], job: 'idle', backend: null, mock: null, mockDelayMs: 0};
const parameters = new URLSearchParams(location.search);
const supplied = parameters.get('t');
let debugFailure = parameters.get('fail');
let token = supplied || sessionStorage.getItem('rf-token') || '';
if (supplied || debugFailure) history.replaceState(null, '', debugFailure ? '/' : location.pathname);

class RequestError extends Error {
  constructor(message, code = 'network', action = '') {
    super(message); this.code = code; this.action = action;
  }
}
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function numberMark(index) { return NUMBER_MARKS[index] || String(index + 1); }
function error(problem) {
  $('error').hidden = !problem;
  if (!problem) return;
  const info = ERRORS[problem.code] || ERRORS.network;
  $('error-title').textContent = info.title;
  $('error-message').textContent = problem.message || String(problem);
  $('error-action').textContent = '怎么办：' + (problem.action || info.action);
}
function renderJob() {
  const copy = JOB_STATES[state.job];
  $('state-badge').textContent = copy.label;
  $('state-badge').dataset.state = state.job;
  $('progress').textContent = copy.note;
}
function setJob(next) {
  if (next === state.job) return;
  if (!TRANSITIONS[state.job].includes(next)) throw new Error('invalid job transition');
  state.job = next;
  renderJob();
}
async function api(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener('abort', abort, {once:true});
  try {
    const response = await fetch(path, {...options, signal: controller.signal,
      headers: {...options.headers, 'X-Token': token}});
    let data;
    try { data = await response.json(); }
    catch (_) { throw new RequestError('服务返回了无法解析的 JSON。', 'parse'); }
    if (!response.ok) {
      if (response.status === 401) {
        state.ready = false; $('access').hidden = false; updateControls();
      }
      throw new RequestError(data.detail || '服务未能处理本次请求。', response.status, data.next_step);
    }
    return data;
  } catch (exc) {
    if (exc.name === 'AbortError') throw new RequestError('等待超过 90 秒。', 504);
    throw exc;
  } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); }
}
function label(mode) { return state.modes.find(item => item.id === mode)?.label || mode; }
function renderBackend(info) {
  if (!['mock', 'real'].includes(info.backend) || typeof info.mock !== 'boolean')
    throw new RequestError('服务后端信息无效。', 'parse');
  state.backend = info.backend;
  state.mock = info.mock;
  state.mockDelayMs = info.mock_delay_ms ?? 0;
  $('backend-badge').textContent = info.backend.toUpperCase() + ' · ' +
    (info.mock ? '演示模式' : info.backend_ready ? '真实后端' : '尚未接入');
  $('backend-badge').hidden = false;
  $('backend-description').textContent = info.mock
    ? '当前为交互演示：每批模拟 ' + (state.mockDelayMs / 1000) +
      ' 秒，按所选任务逐图返回假结果。状态切换与首条黄色警告均为模拟，未连接模型或 GPU。'
    : info.backend_ready ? '当前使用真实模型。自动分类支持多图，其他模式每次只处理一张；请等待完整结果。'
      : 'real 后端不可用，请联系管理员检查服务。';
  $('backend-notice').hidden = !info.mock && info.backend_ready;
  $('footer-info').textContent = info.mock ? '演示数据仅用于界面验收，不代表真实信号识别结果。' : '';
}
function updateControls() {
  $('upload').disabled = state.busy || !!manualAttempt;

  $('task').disabled = (!manualAttempt&&state.busy&&!window.deepUI?.pending()) || !state.modes.length || Boolean(window.voiceUI?.active());
  $('clear').disabled = state.busy || !!manualAttempt || !state.files.length;
  $('files').disabled = state.busy || !!manualAttempt;
  $('question').disabled = state.busy || !!window.voiceUI?.talking();
  $('debug-fail').disabled = state.busy || !state.mock;
  for (const button of $('modes').children) button.disabled = $('task').disabled;
  for(const button of $('previews').querySelectorAll('button'))
    button.disabled = button.classList.contains('remove') ? state.busy || !!manualAttempt : (state.busy&&!manualAttempt)||!!window.voiceUI?.active();
  $('file-count').textContent = state.files.length + ' / 8 张';
  window.voiceUI?.sync();
  updatePanel();
}
const elapsed=ms=>ms<1000?Math.round(ms)+' ms':(ms/1000).toFixed(2)+' s';
let clockHandle=null,clockSerial=0,manualAttempt=null;
function clearTurnClock(){
  clockSerial++;clearInterval(clockHandle);clockHandle=null;$('turn-clock').hidden=true;
}
function turnClock(start){
  clearTurnClock();const serial=clockSerial,el=$('turn-clock');
  const tick=()=>{el.hidden=false;el.textContent='已等待 '+elapsed(performance.now()-start)};
  tick();clockHandle=setInterval(tick,150);
  return ()=>{const ms=Math.max(0,Math.round(performance.now()-start));
    if(serial===clockSerial){clearInterval(clockHandle);el.hidden=false;el.textContent='本轮 '+elapsed(ms)}return ms};
}
function renderModes(){
  $('question-wrap').hidden=false;
  updateControls();
}
async function connect() {
  error(null);
  try {
    const data = await api('/api/modes');
    renderBackend(data);
    state.modes = data.modes; state.ready = data.backend_ready === true;
    sessionStorage.setItem('rf-token', token);
    $('access').hidden = true;
    $('connection').textContent = state.ready ? '服务已连接 · backend=' + data.backend : 'real 后端尚未接入';
    $('token').value = ''; renderModes(); renderHistory(); window.dispatchEvent(new Event('rf-connected'));
    if (debugFailure && state.ready) {
      const failure = debugFailure; debugFailure = null;
      await demonstrateFailure(failure);
    }
  } catch (exc) {
    $('access').hidden = false; $('connection').textContent = '等待访问口令';
    if (token) error(exc);
  }
}
let selectedEntry = null, currentBatch = null, classification = null;
let w=0,h=0,zoom=1,moveX=0,moveY=0,plotW=0,plotH=0,drag=null;

function displayImage() {
  if(window.liveUI?.active())return;
  const entry = selectedEntry;
  $('dropzone').hidden = Boolean(entry);
  $('zoom').hidden = $('plot').hidden = true;
  $('filename').textContent = entry?.file.name || '频谱图';
  $('filename').title = entry?.file.name || '';
  $('coords').textContent = '';
  $('facts').textContent = entry ? '正在读取图片…' : '单批最多 8 张 · 合计 64 MB';
  $('cursor').hidden = true;
  zoom = 1; w = h = moveX = moveY = 0;
  if (!entry) { $('photo').removeAttribute('src'); return; }
  const img = new Image();
  img.onload = () => {
    if (window.liveUI?.active() || entry !== selectedEntry) return;
    w = img.naturalWidth; h = img.naturalHeight;
    $('photo').src = entry.url; $('photo').alt = entry.file.name;
    $('zoom').hidden = $('plot').hidden = false;
    const size = entry.file.size;
    $('facts').textContent = entry.file.name.split('.').pop().toUpperCase() + '　 ' + w + ' × ' + h + ' px　 ' +
      (size >= 1048576 ? (size/1048576).toFixed(1)+' MB' : Math.ceil(size/1024)+' KB');
    $('coords').textContent='X —　Y —'; resize();
  };
  img.onerror = () => {
    if (window.liveUI?.active() || entry !== selectedEntry) return;
    $('facts').textContent = '无法读取图片，请移除后重选。';
    $('dropzone').hidden = false;
    error(new RequestError('图片无法预览。请检查文件是否损坏。',400));
  };
  img.src = entry.url;
}
function selectImage(entry) {
  if ((state.busy&&!manualAttempt)||window.deepUI?.pending()||window.voiceUI?.active()||!state.files.includes(entry)) return;
  if (entry !== selectedEntry) {
    clearTurnClock();window.deepUI?.fileChanged(entry);
    classification = null;
  }
  selectedEntry = entry;
  classification=window.deepUI?.classificationFor(entry)||null;
  for (const [i, thumb] of [...$('previews').children].entries()) {
    thumb.firstChild.setAttribute('aria-pressed',String(state.files[i]===entry));
  }
  displayImage(); updateControls();
}
function previews() {
  const next=state.files.includes(selectedEntry)?selectedEntry:state.files[0]||null;
  clearTurnClock();window.deepUI?.fileChanged(next);selectedEntry=next;
  currentBatch = null; classification = null;
  $('inline-results').replaceChildren(); $('inline-results').hidden = true;
  $('previews').replaceChildren();
  $('previews').hidden = state.files.length < 2;
  state.files.forEach((entry,index) => {
    const card=element('div',undefined,'preview');
    const choose=element('button');choose.title=entry.file.name;
    choose.setAttribute('aria-label','查看第 '+(index+1)+' 张 '+entry.file.name);
    choose.setAttribute('aria-pressed',String(selectedEntry===entry));
    const img=element('img');img.src=entry.url;img.alt='';
    choose.append(img,element('span',String(index+1),'mono'));
    choose.onclick=()=>selectImage(entry);
    const remove=element('button',undefined,'remove');
    remove.append(icon('close'));remove.setAttribute('aria-label','移除 '+entry.file.name);
    remove.onclick=()=>{
      if (state.busy) return;
      URL.revokeObjectURL(entry.url);state.files.splice(index,1);previews();
    };
    card.append(choose,remove);$('previews').append(card);
  });
  displayImage();updateControls();
}

function addFiles(files) {
  if(window.liveUI?.active()||manualAttempt||state.busy)return;
  error(null);
  if (state.files.length + files.length > 8) return error(new RequestError('每批最多 8 张。', 400));
  if ([...state.files.map(entry => entry.file), ...files].reduce((sum, file) => sum + file.size, 0) > 64 * 1024 * 1024)
    return error(new RequestError('本批图片合计不能超过 64MB。', 413));
  for (const file of files) {
    if (!/\.(png|jpe?g|webp|bmp)$/i.test(file.name))
      return error(new RequestError('图片扩展名不支持。', 400, '请选择 PNG、JPG、JPEG、WEBP 或 BMP 图片。'));
    if (file.size > 20 * 1024 * 1024) return error(new RequestError('单张图片不能超过 20MB。', 413));
  }
  if (!files.length) return;
  const first = state.files.length;
  state.files.push(...files.map(file => ({file, url: URL.createObjectURL(file)})));
  selectedEntry = state.files[first];
  previews();
  if (state.ready && !state.mock && state.files.length === 1 && ['question','auto'].includes(state.mode)) {
    api('/api/knowledge/prepare',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({engine:'image'})}).catch(()=>{});
  }
}
async function thumbnail(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new RequestError('图片缩略图无法生成。', 400, '请重新导出该图片后上传。'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d');
    context.fillStyle = '#eff3f6'; context.fillRect(0, 0, 64, 64);
    const scale = Math.min(64 / image.width, 64 / image.height);
    const width = image.width * scale, height = image.height * scale;
    context.drawImage(image, (64 - width) / 2, (64 - height) / 2, width, height);
    return canvas.toDataURL('image/jpeg', 0.75);
  } finally { URL.revokeObjectURL(url); }
}
function validBatch(batch) {
  return batch && typeof batch.req_id === 'string' && Array.isArray(batch.results) &&
    batch.results.length >= 1 && batch.results.length <= 8 &&
    batch.input_count === batch.results.length && Number.isFinite(batch.dur_ms) &&
    typeof batch.requested_mode === 'string' && !Number.isNaN(Date.parse(batch.created_at)) &&
    batch.results.every((row, index) => row && row.index === index + 1 &&
      row.mode === batch.requested_mode && typeof row.name === 'string' &&
      Number.isFinite(row.dur_ms) && Array.isArray(row.warnings) &&
      typeof row.thumbnail === 'string' && (row.thumbnail.startsWith('data:image/jpeg;base64,')||row.mode==='question'&&row.thumbnail===''));
}
function loadHistory() {
  try {
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    state.history = Array.isArray(stored) ? stored.filter(validBatch).slice(0, 30) : [];
  } catch (_) { state.history = []; }
}
function persistHistory() {
  while (state.history.length) {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history)); return; }
    catch (_) {
      if (state.history.length > 1) state.history.pop();
      else { error(new RequestError('浏览器无法保存本地历史。', 'storage')); return; }
    }
  }
}
function renderBatch(batch) {
  state.active = batch;
  $('results').replaceChildren();
  $('empty').hidden = !!batch;
  $('export-json').disabled = $('export-csv').disabled = !batch;
  if (!batch) {
    $('result-count').textContent = '等待提交';
    $('batch-info').textContent = '结果会显示在这里';
    return;
  }
  $('result-count').textContent = batch.results.length + (batch.mock === true ? ' 条演示结果' : ' 条结果');
  $('batch-info').textContent = '本批 ' + batch.results.length + ' 张 · ' +
    (batch.dur_ms / 1000).toFixed(2) + ' 秒';
  batch.results.forEach((result, index) => {
    const card = element('article', undefined, 'result-card'); card.dataset.index = String(index + 1);
    const heading = element('div', undefined, 'card-heading');
    const identity = element('div', undefined, 'result-identity');
    const image = element('img', undefined, 'result-thumbnail');
    image.width = image.height = 64; if(result.thumbnail)image.src=result.thumbnail;else image.hidden=true;
    image.alt = numberMark(index) + ' ' + result.name;
    const name = element('div', undefined, 'result-name');
    name.append(element('span', numberMark(index), 'result-number'), element('strong', result.name));
    identity.append(image, name); heading.append(identity);
    const badges = element('div', undefined, 'result-badges');
    if(result.status)badges.append(element('span',window.deepUI?.names[result.status]||result.status,'badge'));
    if (result.mock === true) badges.append(element('span', '假数据', 'badge'));
    heading.append(badges);
    const body = element('div', undefined, 'card-body');
    body.append(element('p', label(result.mode), 'card-mode'));
    const answer = element('p', String(result.analysis?.summary || (result.count ?? result.answer ?? '—')), 'answer');
    if (result.count !== undefined) answer.append(element('span', '次突发'));
    body.append(answer);
    const meta = element('div', undefined, 'card-meta');
    const finish = result.attempts?.at(-1)?.finish || '—';
    ['版本 ' + result.version, (batch.results.length > 1 ? '摊分耗时 ' : '耗时 ') + (result.dur_ms / 1000).toFixed(2) + ' 秒',
      '结束状态 ' + finish, 'GPU ' + (result.gpu || (result.mock ? '未连接' : 'CLI 未报告'))].forEach(text => meta.append(element('span', text)));
    body.append(meta);
    const flags = [...new Set([result.warn, ...(result.warnings || [])].filter(Boolean))];
    flags.forEach(text => body.append(element('span', text, 'badge warn')));
    const details = element('details');
    if (result.snapshot && result.liveAnswer) body.append(element('p',result.liveAnswer,'sub'));
    if (result.snapshot) body.append(element('p',(result.snapshot.channel||'接收端')+' · 第 '+result.snapshot.sequence+' 帧 · '+new Date(result.snapshot.rx_time*1000).toLocaleString('zh-CN'),'sub'));
    const {thumbnail: ignoredThumbnail, ...metadata} = result;
    details.append(element('summary', '查看原始 JSON'), element('pre', JSON.stringify(metadata, null, 2)));
    body.append(details); card.append(heading, body); $('results').append(card);
  });
  renderHistory();
}
function renderHistory() {
  $('history').replaceChildren();
  $('history-empty').hidden = !!state.history.length;
  $('history-count').textContent = state.history.length + ' 批';
  state.history.forEach(batch => {
    const button = element('button', undefined, 'history-entry' +
      (state.active?.req_id === batch.req_id ? ' active' : ''));
    const title = element('div', undefined, 'history-title');
    const time = element('time', new Date(batch.created_at).toLocaleString('zh-CN',
      {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'}));
    time.dateTime = batch.created_at;
    title.append(time, element('span', [label(batch.requested_mode),window.deepUI?.names[batch.state]].filter(Boolean).join(' · ')));
    button.append(title, element('small', batch.results.length + ' 张 · ' +
      (batch.dur_ms / 1000).toFixed(2) + ' 秒'));
    button.addEventListener('click', () => openBatch(batch)); $('history').append(button);
  });
}
function checkResults(batch, uploads, mode) {
  if (!batch || !Array.isArray(batch.results) || batch.results.length !== uploads.length ||
      batch.input_count !== uploads.length || !Number.isFinite(batch.dur_ms) ||
      typeof batch.req_id !== 'string') throw new RequestError('返回的结果数量与图片数量不一致。', 'parse');
  batch.results.forEach((result, index) => {
    if (!result || typeof result !== 'object') throw new RequestError('返回的结果对象无效。', 'parse');
    const typeOK = mode === 'burst' ? Number.isInteger(result.count) && !('answer' in result)
      : typeof result.answer === 'string' && !('count' in result);
    if (result.id !== uploads[index].id || result.name !== uploads[index].name || result.mode !== mode ||
        result.index !== index + 1 || !Number.isFinite(result.dur_ms) || !Array.isArray(result.warnings) || !typeOK)
      throw new RequestError('返回的图片顺序、模式或结果类型不一致。', 'parse');
  });
}
async function streamAnalysis(entries,uploads){
  const response=await fetch('/api/analysis',{method:'POST',headers:{'Content-Type':'application/json','X-Token':token},
    body:JSON.stringify({ids:uploads.map(row=>row.id)})});
  if(!response.ok){
    const info=await response.json().catch(()=>({}));
    if(response.status===401){state.ready=false;$('access').hidden=false}
    throw new RequestError(info.detail||'无法开始分析。',response.status);
  }
  const reader=response.body.getReader(),dec=new TextDecoder();
  let buffer='',batch;
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    buffer+=dec.decode(value,{stream:true});
    let stop;
    while((stop=buffer.indexOf('\n'))>=0){
      const message=JSON.parse(buffer.slice(0,stop));buffer=buffer.slice(stop+1);
      if(message.kind==='error')throw new RequestError(message.detail,message.status);
      if(message.kind==='row'){
        const {index,id,analysis}=message;
        if(!uploads[index]||uploads[index].id!==id)throw new RequestError('参数对应的图片已变化。','parse');
        entries[index].analysis=analysis;
        if(batch)batch.results[index].analysis=analysis;
        if(entries[index]===selectedEntry&&!window.liveUI?.active())updatePanel();
      }
      if(message.kind==='classified'||message.kind==='done'){
        batch=message.batch;
        checkResults(batch,uploads,'auto');
        for(const [i,row] of batch.results.entries()){
          row.thumbnail=uploads[i].thumbnail;
          entries[i].analysis=row.analysis;
          window.deepUI.seed(entries[i],uploads[i],batch,row);
        }
        if(message.kind==='done')return batch;
        state.busy=false;state.job='done';renderJob();updateControls();
      }
    }
  }
  throw new RequestError('分析连接中断，已保留收到的结果。','network');
}
async function sendQuestion(){
  if($('send-question').disabled)return;
  if(window.liveUI?.active())return window.liveUI.submit();
  const q=$('question').value.trim();
  if(!state.mock)return window.deepUI.offline(q,selectedEntry);
  return submit(true);
}
async function submit(ask=false){
  if(!ask&&window.liveUI?.active())return window.liveUI.analyze();
  if(state.busy||manualAttempt||!state.ready||!selectedEntry)return;
  const entries=ask?[selectedEntry]:[...state.files],mode=ask?'question':'auto';
  const start=performance.now(),timers=[];
  manualAttempt=Symbol('analysis');
  error(null);state.busy=true;setJob('queued');updateControls();
  try{
    const uploads=[];
    for(const entry of entries){
      const info=await api('/api/upload',{method:'POST',body:entry.file,
        headers:{'Content-Type':'application/octet-stream','X-Filename':encodeURIComponent(entry.file.name)}});
      uploads.push({...info,thumbnail:await thumbnail(entry.file)});
    }
    let batch;
    if(state.mock){
      timers.push(setTimeout(()=>setJob('loading'),state.mockDelayMs*.25));
      timers.push(setTimeout(()=>setJob('inferring'),state.mockDelayMs*.65));
      batch=await api('/api/infer'+($('debug-fail').checked?'?fail=1':''),{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:uploads.map(r=>r.id),mode,
        question:ask?$('question').value.trim():null})});
      checkResults(batch,uploads,mode);
      batch.results.forEach((row,i)=>{
        row.thumbnail=uploads[i].thumbnail;
        if(!ask)entries[i].analysis=row.analysis;
      });
      if(ask){
        const card=element('article',undefined,'turn'),body=element('div',undefined,'conversation');
        body.append(element('strong',$('question').value,'q'),element('p',batch.results[0].answer,'a'));
        card.append(element('span',numberMark($('voice-turns').childElementCount)),body);
        $('voice-turns').append(card);$('question').value='';
      }
    }else batch=await streamAnalysis(entries,uploads);
    batch.created_at=new Date().toISOString();batch.requested_mode=mode;
    batch.elapsed_ms=Math.round(performance.now()-start);
    state.history.unshift(batch);state.history=state.history.slice(0,30);
    if(!ask)currentBatch=batch;
    persistHistory();renderBatch(batch);renderHistory();
    if(!window.deepUI?.pending()){state.job='done';renderJob()}
  }catch(exc){
    error(exc);
    if(!window.deepUI?.pending()){state.job='failed';renderJob()}
  }finally{
    timers.forEach(clearTimeout);manualAttempt=null;
    if(!window.deepUI?.pending())state.busy=false;
    updateControls();
  }
}
async function demonstrateFailure(failure) {
  state.busy = true; setJob('queued'); updateControls();
  try {
    await api('/api/infer?fail=' + encodeURIComponent(failure),
      {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
  } catch (exc) { setJob('failed'); error(exc); }
  finally { state.busy = false; updateControls(); }
}
function download(kind) {
  if (!state.active) return;
  const batch = state.active;
  let body, mime;
  if (kind === 'json') { body = JSON.stringify(batch, null, 2); mime = 'application/json'; }
  else {
    const fields = ['index', 'name', 'analysis', 'mode','status','ok', 'answer', 'count', 'version', 'dur_ms', 'cached', 'mock', 'warn', 'warnings'];
    const cell = value => {
      let text = Array.isArray(value) ? value.join('；') : String(value ?? '');
      if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    body = '\uFEFF' + [fields.map(cell).join(','), ...batch.results.map(result =>
      fields.map(field => cell(field==='analysis'?result.analysis?.rows.map(r=>r.label+' '+r.value+' '+r.source).join('；'):result[field])).join(','))].join('\r\n');
    mime = 'text/csv;charset=utf-8';
  }
  const url = URL.createObjectURL(new Blob([body], {type: mime}));
  const link = element('a'); link.href = url; link.download = 'rfgpt-' + batch.req_id + '.' + kind;
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('dismiss-error').addEventListener('click', () => error(null));
$('access').addEventListener('submit', event => { event.preventDefault(); token = $('token').value.trim(); connect(); });
$('dropzone').addEventListener('click', () => { if (!state.busy) $('files').click(); });
$('dropzone').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault(); if (!state.busy) $('files').click();
  }
});
$('files').addEventListener('change', event => { addFiles([...event.target.files]); event.target.value = ''; });
['dragenter', 'dragover'].forEach(type => $('dropzone').addEventListener(type, event => {
  event.preventDefault(); $('dropzone').classList.add('dragover');
}));
['dragleave', 'drop'].forEach(type => $('dropzone').addEventListener(type, event => {
  event.preventDefault(); $('dropzone').classList.remove('dragover');
}));
$('dropzone').addEventListener('drop', event => addFiles([...event.dataTransfer.files]));
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => event.preventDefault());
$('plane').addEventListener('dragover', e => {e.preventDefault(); $('plane').classList.add('over');});
$('plane').addEventListener('dragleave', e => {if (!$('plane').contains(e.relatedTarget)) $('plane').classList.remove('over');});
$('plane').addEventListener('drop', e => {
  e.preventDefault(); $('plane').classList.remove('over');
  if (!$('dropzone').contains(e.target)) addFiles([...e.dataTransfer.files]);
});
document.addEventListener('paste', event => {
  if (window.liveUI?.active()) return;
  if ($('view-upload').hidden) return;
  const files = [...event.clipboardData.files];
  if (files.length) { event.preventDefault(); addFiles(files); }
});
$('question').addEventListener('input', () => {
  if (window.liveUI?.active()) window.liveUI.input();
  const n = [...$('question').value].length;
  $('question-count').textContent = n + ' / 500' + (n > 500 ? ' · 已保留全文，请删减后发送' : '');
  $('question-count').classList.toggle('over-limit', n > 500);
  updateControls();
});
$('submit').addEventListener('click',()=>submit());
$('send-question').addEventListener('click',sendQuestion);
$('clear').addEventListener('click', () => {
  state.files.forEach(entry => URL.revokeObjectURL(entry.url)); state.files = []; previews();
});
$('clear-history').addEventListener('click', () => {
  try { localStorage.removeItem(HISTORY_KEY); }
  catch (_) { return error(new RequestError('无法清除浏览器历史。', 'storage')); }
  state.history = []; currentBatch = null; renderBatch(null); renderHistory(); updatePanel();
});
$('export-json').addEventListener('click', () => download('json'));
$('export-csv').addEventListener('click', () => download('csv'));
$('debug-fail').checked = false;
const all = q => [...document.querySelectorAll(q)];
const paths={
 clock:'M3 12a9 9 0 1 0 2.64-6.36L3 8m0-5v5h5m4 0v5l3 2',
 sliders:'M4 6h8m4 0h4M4 18h4m4 0h8M14 3a3 3 0 1 0 0 6 3 3 0 1 0 0-6M10 15a3 3 0 1 0 0 6 3 3 0 1 0 0-6',
 upload:'M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
 download:'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
 down:'m6 9 6 6 6-6', photo:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 7a1.5 1.5 0 1 0 .01 0M4 18l5-5 3 3 5-6 4 5',
 minus:'M5 12h14',plus:'M5 12h14M12 5v14',expand:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
 layers:'m2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5',
 code:'m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',timer:'M9 2h6m-3 0v3m6 2 2-2m-8 4v5m8-1a8 8 0 1 1-16 0 8 8 0 1 1 16 0Z',
 copy:'M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1',
 mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0V5ZM5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6',
 wave:'M2 10v4m4-8v12m4-15v18m4-13v8m4-11v14m4-9v4',
 square:'M6 6h12v12H6z',laptop:'M4 16V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v11M2 17h20l-1 3H3l-1-3Z',
 split:'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm8 0v18',
 reset:'M3 4v6h6M3 10a9 9 0 1 1 2 8',close:'m6 6 12 12M6 18 18 6',check:'M4 12l5 5L20 6',
 arrow:'m9 6 6 6-6 6',trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'
};
function icon(name){
 const node=document.createElementNS('http://www.w3.org/2000/svg','svg');
 for(const [k,v] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))node.setAttribute(k,v);
 const path=document.createElementNS(node.namespaceURI,'path');path.setAttribute('d',paths[name]);node.append(path);return node;
}
all('[data-i]').forEach(node=>node.append(icon(node.dataset.i)));

function ticks(axis,len,size,offset,vertical){
 axis.replaceChildren();
 if(size<60)return;
 const divisions=size<96?1:size<280?2:4;
 for(let i=0;i<=divisions*4;i++){
  const fraction=i/(divisions*4),value=Math.max(0,Math.min(len,Math.round((fraction*size-offset)*len/(zoom*size))));
  const key=vertical?'top':'left',tick=element('b');
  tick.style[key]=fraction*100+'%';axis.append(tick);
  if(i%4===0){const label=element('span',window.liveUI?.axis(value,vertical)??value);label.style[key]=fraction*100+'%';axis.append(label)}
 }
}
function transform(){
 if(!plotW||!plotH)return;
 moveX=Math.min(0,Math.max(plotW*(1-zoom),moveX));moveY=Math.min(0,Math.max(plotH*(1-zoom),moveY));
 $('photo').style.transform='translate('+moveX+'px,'+moveY+'px) scale('+zoom+')';
 $('fit').textContent=Math.round(zoom*100)+'%';$('minus').disabled=zoom<=1;$('plus').disabled=zoom>=4;
 $('viewport').style.cursor=zoom>1?(drag?'grabbing':'grab'):'crosshair';
 $('viewport').style.touchAction=zoom>1?'none':'pan-y';
 ticks($('axisX'),w,plotW,moveX,false);ticks($('axisY'),h,plotH,moveY,true);
}
function resize(){
 const width=$('plane').clientWidth,height=$('plane').clientHeight;
 if(!width||!height||!w||!h||$('plot').hidden)return;
 const rulers=!document.body.classList.contains('no-rulers'),small=width<500;
 const padX=rulers?(small?88:112):48,padY=rulers?80:48;
 const scale=Math.min((width-padX)/w,(height-padY)/h);
 const oldW=plotW,oldH=plotH;
 plotW=Math.max(1,Math.floor(w*scale));plotH=Math.max(1,Math.floor(h*scale));
 if(oldW&&oldH){moveX*=plotW/oldW;moveY*=plotH/oldH}
 $('plot').style.width=plotW+'px';$('plot').style.height=plotH+'px';transform();
}
new ResizeObserver(resize).observe($('plane'));
function scale(f){
 const prev=zoom;zoom=Math.max(1,Math.min(4,f));
 moveX=plotW/2+(moveX-plotW/2)*zoom/prev;moveY=plotH/2+(moveY-plotH/2)*zoom/prev;transform();
}
$('plus').onclick=()=>scale(zoom+.5);$('minus').onclick=()=>scale(zoom-.5);$('fit').onclick=()=>scale(1);
$('viewport').onkeydown=e=>{if(e.key==='+'||e.key==='=')scale(zoom+.5);if(e.key==='-')scale(zoom-.5);if(e.key==='0')scale(1)};
$('viewport').onpointerdown=e=>{
 if(zoom<=1)return;drag={x:e.clientX,y:e.clientY,mx:moveX,my:moveY};$('viewport').setPointerCapture(e.pointerId);
};
$('viewport').onpointermove=e=>{
 if(drag){moveX=drag.mx+e.clientX-drag.x;moveY=drag.my+e.clientY-drag.y;transform()}
 const r=$('viewport').getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;
 const px=Math.min(w-1,Math.max(0,Math.floor((x-moveX)/zoom/plotW*w)));
 const py=Math.min(h-1,Math.max(0,Math.floor((y-moveY)/zoom/plotH*h)));
 $('coords').textContent='X '+px+'　Y '+py;
 $('cursor').hidden=!!drag;$('cursor').style.setProperty('--x',x+'px');$('cursor').style.setProperty('--y',y+'px');
};
function leave(){drag=null;$('cursor').hidden=true;$('coords').textContent='X —　Y —';transform()}
$('viewport').onpointerup=$('viewport').onpointercancel=$('viewport').onpointerleave=leave;

const signals = {
  nr:['5G NR','第五代移动通信 · 新空口'], lte:['LTE','长期演进技术'],
  wlan:['WLAN','无线局域网'], bluetooth:['Bluetooth','蓝牙'],
  dvbs2:['DVB-S2','第二代卫星数字视频广播'], umts:['UMTS','通用移动通信系统']
};
const modeTitle = () => state.modes.find(m=>m.id===state.mode)?.label || '选择任务';
const turns = () => [...$('voice-turns').children].map((el,i)=>{
  const body=el.querySelector('.conversation');
  return {...(body.dataset.frame?JSON.parse(body.dataset.frame):{}),
    ...(body.dataset.prior?{prior:JSON.parse(body.dataset.prior)}:{}),index:i+1, question:el.querySelector('strong').textContent,answer:body.querySelector('.a').textContent,
    mode:body.dataset.mode||'',status:body.dataset.status||'',outputs:window.deepUI?.snapshotOutputs(body)||{},original:body.querySelector('details:not([data-output]) pre')?.textContent||'',
    translation:body.querySelector('details p')?.textContent||'',dur_ms:body.dataset.ms?Number(body.dataset.ms):null};
});
const primaryFields=['信号状态','信号类型','信号数量','用户数量','时间占用','占用带宽','信号重叠','调制方式'];
function paintAnalysis(title,record,idle='待分析',warnings=[]){
  $('analysis-object').textContent=title;
  const rows=record?.rows || primaryFields.map(label=>({label,value:idle}));
  const content=rows.map(({label,value,source})=>{
    const row=element('div');
    row.append(element('dt',label),element('dd',value));
    if(source)row.append(element('small',source));
    return row;
  });
  $('analysis-fields').replaceChildren(...content);
  $('warning').textContent=[...new Set(warnings.filter(Boolean))].join('　');
  $('warning').hidden=!$('warning').textContent;
}
window.analysisUI={
  live(frame,record){
    if(!frame){paintAnalysis('实采',null,'等待接收');return}
    const title=[frame.channel,'第 '+frame.sequence+' 帧',new Date(frame.rx_time*1000).toLocaleTimeString('zh-CN',{hour12:false})].join(' · ');
    if(!record){
      const m=frame.measure||{};
      const values={'信号状态':frame.quality==='ok'?'已接收':'接收证据不足'};
      if(frame.quality==='ok'&&m.bandwidth_hz)values['占用带宽']=Number((m.bandwidth_hz/1e6).toFixed(6))+' MHz';
      if(frame.quality==='ok'&&Number.isFinite(m.active_fraction))values['时间占用']=(m.active_fraction*100).toFixed(1)+'%';
      record={rows:primaryFields.map(label=>({label,value:values[label]||(frame.quality==='ok'?'待分析':'证据不足'),
        source:values[label]?'接收测量':''}))};
    }
    paintAnalysis(title,record);
  }
};
function updatePanel(){
  const live=window.liveUI?.active(),style=$('answer-style');
  const speaking=!!window.voiceUI?.talking(),active=!!window.voiceUI?.active();
  style.disabled=state.busy||speaking;
  style.options[1].textContent='快速识别';
  $('answer-mode').hidden=!!state.mock;
  $('question-image').hidden=!!live;
  if(live)return window.liveUI.paint();
  const q=$('question').value.trim(),i=state.files.indexOf(selectedEntry);
  const general=window.deepUI?.general(q);
  const title=selectedEntry?'图片 '+(i+1):'';
  $('question-image').textContent=general||!selectedEntry?'正在询问：通信知识':'正在询问：'+title+' · '+selectedEntry.file.name;
  const n=$('voice-turns').childElementCount;
  $('new-chat').disabled=state.busy&&!window.deepUI?.pending();
  $('voice-log').hidden=!(n||speaking);
  $('count').textContent=n+' 轮';
  $('copy').disabled=!n;
  $('raw').hidden=!(n||currentBatch);
  $('export').disabled=!(n||currentBatch);
  $('job').hidden=!(state.busy||manualAttempt||['classified_only','interrupted'].includes(state.job));
  $('question-count').hidden=!$('question').value;
  $('question').placeholder=selectedEntry?'询问这张频谱图，或直接提问通信知识…':'输入通信知识问题，或先选择频谱图…';
  $('composer').hidden=speaking;
  $('compose-wrap').classList.toggle('voice-only',speaking);
  const slot=speaking?$('standalone-voice'):$('inside-voice');
  if($('voice-start').parentElement!==slot)slot.append($('voice-start'));
  $('voice-start').classList.toggle('secondary-voice',!!q);
  $('submit').hidden=false;
  $('submit').disabled=!state.ready||state.busy||active||!!manualAttempt||!state.files.length;
  $('submit').textContent=manualAttempt?'分析中…':'开始分析';
  $('send-question').hidden=speaking;
  $('send-question').disabled=!state.ready||state.busy||active||!q||[...q].length>500||(!general&&!selectedEntry);
  $('send-question').textContent=state.busy&&!manualAttempt?'回答中…':'发送';
  $('debug-wrap').hidden=!state.mock;
  const row=window.deepUI?.classificationFor(selectedEntry)||classification;
  paintAnalysis(title,selectedEntry?.analysis||row?.analysis,selectedEntry?'待分析':'等待选图',row?.warnings);
  if(manualAttempt&&!state.busy){
    $('state-badge').textContent='分析中';
    $('progress').textContent='图片分类已完成，正在补充可用参数。';
  }
}
function startConversation(){
  $('count').textContent='0 轮';
}
function showClassification(row){
  classification=row;
  if(selectedEntry)selectedEntry.analysis=row.analysis;
  updatePanel();
}
let messageTimer;
function notify(msg){
  clearTimeout(messageTimer);$('toast').textContent=msg;$('toast').hidden=false;
  messageTimer=setTimeout(()=>$('toast').hidden=true,3000)
}
function openPane(id,title){
  hideMenu();
  $('dialog-title').textContent=title;
  for(const panel of $('body').children)panel.hidden=panel.id!==id;
  $('dialog').classList.toggle('wide',id==='batch-panel');
  if(!$('dialog').open)$('dialog').showModal();
  $('dialog').scrollTop=0;
  return $(id);
}
function dynamic(title) {
  const panel=openPane('dynamic',title);panel.replaceChildren();return panel;
}
function action(title,desc,fn) {
  const button=element('button',undefined,'action'),label=element('span',title);
  label.append(element('small',desc));button.append(label,icon('arrow'));
  button.onclick=()=>{$('dialog').close();fn()};
  return button;
}
function openBatch(batch){
  renderBatch(batch);openPane('batch-panel','分析详情');
}
$('close').onclick=()=>$('dialog').close();
$('shrink').onclick=()=>$('full').close();
all('dialog').forEach(d=>d.addEventListener('click',e=>{
  if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close()}
}));
$('expand').onclick=()=>{
  if(window.liveUI?.active())return window.liveUI.expand();
  if(!selectedEntry)return;
  $('enlarged').src=selectedEntry.url;$('full-name').textContent=selectedEntry.file.name;$('full').showModal();
};
$('full').onclose=()=>$('enlarged').removeAttribute('src');
$('upload').onclick=()=>$('files').click();
$('open-history').onclick=()=>{renderHistory();openPane('history-panel','历史记录')};
$('settings').onclick=()=>openPane('settings-panel','显示设置');
$('model-link').onclick=()=>openPane('model-panel','语音模型');
function applySettings(){
  document.body.dataset.color=$('accent').value;
  document.body.classList.toggle('dense',$('compact').checked);
  document.body.classList.toggle('no-rulers',!$('rulers').checked);resize();
}
try {
  const prefs=JSON.parse(localStorage.getItem('rf-ui-prefs')||'{}');
  $('accent').value=prefs.accent==='green'?'green':'black';
  $('compact').checked=prefs.compact===true;$('rulers').checked=prefs.rulers!==false;
}catch(_){}
applySettings();
$('settings-panel').addEventListener('change',()=>{
  applySettings();
  try{localStorage.setItem('rf-ui-prefs',JSON.stringify({accent:$('accent').value,
    compact:$('compact').checked,rulers:$('rulers').checked}))}catch(_){}
});
function hideMenu(){$('modes').hidden=true}
$('copy').onclick=async()=>{
  const text=turns().map(t=>t.index+'. '+t.question+'\n'+t.answer).join('\n\n');
  try{await navigator.clipboard.writeText(text);notify('已复制对话。')}
  catch(_){dynamic('复制对话').append(element('pre',text))}
};
$('raw').onclick=()=>{
  const data=$('voice-log').hidden?[]:turns();
  if(!data.length){if(currentBatch)openBatch(currentBatch);return}
  const box=dynamic('回答详情');
  if(currentBatch&&!window.liveUI?.active())box.append(action('查看手动分析结果',currentBatch.results.length+' 张',()=>openBatch(currentBatch)));
  for(const t of data) {
    box.append(element('strong',String(t.index).padStart(2,'0')+'　'+t.question),element('p',[label(t.mode),t.dur_ms===null?'':(t.dur_ms/1000).toFixed(3)+' s'].filter(Boolean).join(' · ')),
      element('h4','本轮回答'),element('pre',t.answer));
    for(const [name,value] of Object.entries(t.outputs))box.append(element('h4',name),element('pre',value));
    if(t.original)box.append(element('pre',t.original));
    if(t.translation)box.append(element('p',t.translation));
  }
};
function exportTurns(kind){
  const rows=turns(),channels=[...new Set(rows.map(t=>t.channel).filter(Boolean))],file=window.liveUI?.active()?(channels.join(' + ')||'接收端'):state.files[0]?.file.name||'';
  const fields=['index','question','answer','mode','status','outputs','original','translation','dur_ms'];
  if(window.liveUI?.active())fields.push('channel','frame_id','generation','rx_time','sha256','sequence');
  if(rows.some(t=>t.prior))fields.push('prior');
  const cell=v=>'"'+String(v??'').replace(/^[=+\-@\t\r]/,"'$&").replaceAll('"','""')+'"';
  const body=kind==='json'?JSON.stringify({file,turns:rows},null,2):'\uFEFF'+[fields.join(','),...rows.map(row=>fields.map(k=>cell((k==='prior'||k==='outputs')&&row[k]?JSON.stringify(row[k]):row[k])).join(','))].join('\r\n');
  const link=element('a'),url=URL.createObjectURL(new Blob([body],{type:kind==='json'?'application/json':'text/csv;charset=utf-8'}));
  link.href=url;link.download='rfgpt-dialogue.'+kind;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$('export').onclick=()=>{
  const box=dynamic('导出记录'),rows=$('voice-log').hidden?[]:turns();
  if(rows.length)for(const type of ['json','csv'])box.append(action('对话 · '+type.toUpperCase(),rows.length+' 轮 · 含回答状态与各步输出',()=>exportTurns(type)));
  const batch=window.liveUI?.active()?window.liveUI.currentBatch():currentBatch;
  if(batch)for(const type of ['json','csv'])box.append(action('分析结果 · '+type.toUpperCase(),batch.results.length+' 张图片',()=>{
    renderBatch(batch);download(type);
  }));
};
$('question').addEventListener('keydown',e=>{
  if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){
    e.preventDefault();sendQuestion();
  }
});
$('work-views').addEventListener('click',()=>hideMenu());

loadHistory(); renderJob(); renderHistory(); updateControls(); connect();
