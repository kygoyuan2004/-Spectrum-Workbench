'use strict';
(() => {
  const base = '/api/knowledge/';
  const supported = window.isSecureContext && navigator.mediaDevices?.getUserMedia &&
    window.MediaRecorder && (window.AudioContext || window.webkitAudioContext);
  const labels = {nr:'5G 新空口（NR）', lte:'4G 长期演进（LTE）', bluetooth:'蓝牙',
    wlan:'无线局域网（Wi-Fi）', dvbs2:'第二代卫星数字视频广播（DVB-S2）', umts:'第三代移动通信（UMTS）'};
  let session = null, serial = 0, models = {}, poll, revision = 0, logFile;
  const current = (s,n) => session === s && s.id === serial && s.turn === n;
  const say = text => {
    $('voice-status').textContent = text;
    $('voice-status').hidden = !session && text === '可以询问通信知识，或选择图片提问。';
  };
  const ready = key => models[key]?.status === 'ready';
  const short = (v,n) => [...v].slice(0, Math.max(0,n)).join('');
  const len = v => [...v].length;

  let hasSerena=false;
  const barge=$('voice-barge'), pause=$('voice-wait');
  function preference(key,fallback){
    try{return localStorage.getItem('rfgpt-speech-'+key)||fallback}catch{return fallback}
  }
  function save(key,value){try{localStorage.setItem('rfgpt-speech-'+key,value)}catch{}}
  try{localStorage.removeItem('rfgpt-speech-engine')}catch{}
  pause.value=preference('pause','640')==='1200'?'1200':'640';
  pause.onchange=()=>save('pause',pause.value);
  const asrChoice=$('asr-choice');
  asrChoice.value=['qwen','whisper'].includes(preference('asr','auto'))?preference('asr','auto'):'auto';
  asrChoice.onchange=()=>{save('asr',asrChoice.value);preheat()};
  function preheat(){
    if(!state.ready)return;
    api(base+'prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({engine:'serena',asr_model:asrChoice.value})}).catch(()=>{});
  }
  function spokenText(text){
    const digits='零一二三四五六七八九';
    const units={'GHz':'吉赫兹','MHz':'兆赫兹','kHz':'千赫兹','Hz':'赫兹','MS/s':'兆采样每秒','dB':'分贝','ms':'毫秒'};
    text=text.replace(/(?:IEEE\s*)?802\.11(ac|a|n|ax|be)(?![a-z])/gi,(_,t)=>'八零二点一一 '+t.toUpperCase().split('').join(' ')+' ')
      .replace(/(?:Mbps|Mb\/s)/gi,'兆比特每秒').replace(/Wi-?Fi/gi,'无线网络');
    let value=text.replace(/[\r\n]+/g,'。')
      .replace(/(\d+)(?:\.(\d+))?\s*(GHz|MHz|kHz|Hz|MS\/s|dB|ms)(?![A-Za-z])/g,
        (_,a,b,u)=>a+(b?'点'+[...b].map(x=>digits[Number(x)]).join(''):'')+units[u])
      .replace(/WLAN\s*无线局域网/gi,'无线局域网').replace(/5G\s*(?:新空口（NR）|NR)/gi,'五 G 新空口')
      .replace(/\b(PDCCH|PDSCH|CSI-RS|DM-RS|PTRS|QPSK|MCS|LTE|NR|OFDM)\b/g,x=>x.replace(/-/g,'').split('').join(' '))
      .replace(/。+/g,'。').trim();
    value=value.replace(/[，,；;、：:\s]+$/u,'').replace(/[，,；;、：:]+([。！？])/gu,'$1');
    return /[。！？.!?]$/.test(value)?value:value+'。';
  }
  function splitSpeech(text){
    const out=[];
    function add(line){
      line=line.trim().replace(/[，,、；;：:]+$/u,'。');
      if(!/[\p{L}\p{N}]/u.test(line))return;
      const prev=out.at(-1);
      if(prev&&(prev.length<9||line.length<7)&&prev.length+line.length<=52)out[out.length-1]+=line;
      else out.push(line);
    }
    for(let part of text.match(/[^。！？!?]+[。！？!?]*/g)||[]){
      part=part.trim();
      while(part.length>44){
        let cut=part.slice(0,36).search(/[，；,、]/);
        if(cut<7)cut=Math.max(part.lastIndexOf('，',40),part.lastIndexOf(' ',40));
        if(cut<7)cut=39;
        while(cut<part.length-1 && /[\d.a-zA-Z]/.test(part[cut]) && /[\d.a-zA-Z]/.test(part[cut+1]))cut++;
        if(cut>=100)cut=80;
        add(part.slice(0,cut+1));part=part.slice(cut+1).trim();
      }
      if(part)add(part);
    }
    return out;
  }
  const constraints={audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1}};
  function closeMonitor(m){
    if(!m)return;
    clearInterval(m.timer);m.source?.disconnect();m.delay?.disconnect();
    m.stream?.getTracks().forEach(t=>t.stop());m.dest?.stream.getTracks().forEach(t=>t.stop());
  }
  function stopMonitor(s){closeMonitor(s.monitor);s.monitor=null}
  async function watch(s,n){
    if(!barge.checked||s.monitor||!current(s,n)||s.phase!=='play')return;
    const m=s.monitor={};
    try{
      const stream=await navigator.mediaDevices.getUserMedia(constraints);
      if(!current(s,n)||s.monitor!==m||!barge.checked||s.phase!=='play'){stream.getTracks().forEach(t=>t.stop());return}
      m.stream=stream;
      const a=s.context.createAnalyser();a.fftSize=2048;
      m.source=s.context.createMediaStreamSource(stream);m.source.connect(a);
      // Local pre-roll keeps the first syllable when speaking over a response.
      m.delay=s.context.createDelay(1);m.delay.delayTime.value=.25;
      m.dest=s.context.createMediaStreamDestination();m.source.connect(m.delay);m.delay.connect(m.dest);
      const samples=new Float32Array(a.fftSize);let hits=0,noise=.004;
      sync();
      m.timer=setInterval(()=>{
        if(s.monitor!==m||!current(s,n)||s.phase!=='play')return;
        a.getFloatTimeDomainData(samples);
        let e=0;for(const v of samples)e+=v*v;
        const rms=Math.sqrt(e/samples.length);
        if(rms>Math.max(.023,noise*4)){
          if(!hits&&s.live)m.seen=window.liveUI.seen();
          hits++;
        }else{hits=Math.max(0,hits-2);noise=noise*.94+.06*Math.min(rms,.02)}
        if(hits>=4){
          s.monitor=null;clearInterval(m.timer);mark('barge',s,n);
          ++s.turn;s.abort?.abort();silence(s);s.pending=null;
          s.carry=m;listen(s);
        }
      },36);
    }catch{
      closeMonitor(m);
      if(current(s,n)&&s.monitor===m){s.monitor=null;barge.checked=false;sync();say('无法启用说话打断，仍可点“打断”。')}
    }
  }
  barge.onchange=()=>{
    if(!session)return;
    if(!barge.checked){stopMonitor(session);sync()}
    else if(session.phase==='play')watch(session,session.turn);
  };
  async function audioBuffer(s,n,buf){
    if(!current(s,n))return;
    if(s.context.state!=='running')throw new Error('请点“重试播报”启用声音。');
    await new Promise(resolve=>{
      const src=s.source=s.context.createBufferSource();
      src.buffer=buf;src.connect(s.context.destination);
      src.onended=()=>{src.disconnect();s.source=null;s.cancelAudio=null;resolve()};
      s.cancelAudio=resolve;src.start();mark('play',s,n);
      const first=buf.getChannelData(0).findIndex(v=>Math.abs(v)>.01);
      if(first>=0)window.dispatchEvent(new CustomEvent('rf-voice-stage',{detail:{
        event:'pcmOnset',session:s.id,turn:n,at:performance.now()+first*1000/buf.sampleRate}}));
    });
  }
  async function serena(s,n,text){
    const parts=s.retryParts||splitSpeech(spokenText(text));
    s.retryParts=null;
    const recent=s.recentClips??=new Map();
    const load=async part=>{
      if(recent.has(part))return recent.get(part);
      try{
        const bytes=await request(s,n,base+'serena',{text:part},true);
        const buf=await s.context.decodeAudioData(bytes);
        if(!buf.length)throw Error('empty');
        if(current(s,n)){
          if(recent.size>=6)recent.delete(recent.keys().next().value);
          recent.set(part,buf);
        }
        return buf;
      }catch{return null}
    };
    if(!parts.length)throw new Error('没有可播报的内容。');
    let task=load(parts[0]);
    for(let i=0;i<parts.length;i++){
      const buf=await task;
      if(!current(s,n))return '';
      if(!buf){
        s.retryParts=parts.slice(i);
        throw new Error('Serena 暂不可用，回答已保留。请点“重试播报”。');
      }
      if(i+1<parts.length)task=load(parts[i+1]);
      say('Serena 正在播报');await audioBuffer(s,n,buf);
      if(!current(s,n))return '';
    }
    return '';
  }

  function sync() {
    const s = session;
    if (!window.liveUI?.active() && logFile && logFile !== selectedEntry) {
      logFile = null;
      $('voice-turns').replaceChildren(); $('voice-log').hidden = true;
    }
    if (s && (s.live ? !window.liveUI?.active() : (s.draft ? state.mode !== 'question' : s.entry !== selectedEntry))) {
      end(s.draft ? '已取消口述。' : '图片已切换，对话已结束。'); return;
    }
    const can = Boolean(supported && state.ready && !state.busy && ready('speech'));
    $('dictation').hidden = $('voice').hidden || (!!s && !s.draft);
    $('dictate').disabled = s ? !s.draft || s.phase !== 'listen' : !can;
    $('dict-label').textContent = s?.draft && s.phase === 'listen' ? '停止并转写' : '口述';
    $('dict-cancel').hidden = !s?.draft;
    $('voice-start').hidden = !!s && !s.draft;
    $('voice-settings').hidden = $('voice').hidden || !!s?.draft || !ready('speech') || !supported;
    $('voice-start').disabled = !can || !!s || (window.liveUI?.active() ? !window.liveUI.canAsk() : (!selectedEntry && state.mock)) || !hasSerena;
    $('voice-end').hidden = !s || s.draft;
    $('voice-interrupt').hidden = !s || s.draft || !['play','infer','transcribe'].includes(s.phase);
    $('voice-interrupt').disabled = !['play','infer','transcribe'].includes(s?.phase);
    $('voice-resume').hidden = s?.phase !== 'paused';
    $('voice-resume').textContent = s?.pending ? '重试播报' : '继续听';
    const live = (s?.phase === 'listen' && !!s.stream) || !!s?.monitor?.stream;
    $('voice-mic').textContent = s?.monitor?.stream ? '播报中 · 正在收音' : live ? '正在收音' : s?.phase === 'allow' ? '请求麦克风' : '麦克风已关闭';
    $('voice-mic').dataset.live = String(live);
    $('voice-mic').hidden = !s;
    $('voice-controls').hidden = !s || s.draft;
    $('composer').hidden = !!s && !s.draft;
    $('voice-start').classList.toggle('secondary-voice', state.mode === 'question' && !!$('question').value);
    $('voice-start').hidden = $('voice').hidden || !!s;
    $('voice').classList.toggle('active', !!s);
    $('voice').classList.toggle('talking', !!s && !s.draft);
    $('voice').classList.toggle('recording', !!live);
    updatePanel();
  }

  async function refresh(model) {
    const tag = ++revision;
    clearTimeout(poll);
    try {
      const res = await api(base+'speech-model', model ? {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model})} : {});
      if (tag !== revision) return;
      models = res.models;
      hasSerena=!!res.serena;
      $('voice').hidden = false;
      $('voice-models').replaceChildren();
      $('voice-models').append(element('div','Serena · '+(hasSerena?'已就绪':'暂不可用')));
      let downloading = false;
      for (const row of Object.values(models)) {
        const mb = Math.round(row.totalBytes / 1e6);
        const progress = row.status === 'downloading';
        downloading ||= progress;
        const line = element('div', row.purpose + ' · ' + mb + ' MB · ' +
          (ready(row.id) ? '已就绪' : progress ? '已下载 ' + Math.floor(row.downloadedBytes / 1e6) + ' MB' :
            row.error || '未下载'));
        if (!ready(row.id) && !progress) {
          const btn = element('button',row.error ? '修复' : '下载','small-button');
          btn.onclick = () => { btn.disabled = true; refresh(row.id); };
          line.append(btn);
        }
        $('voice-models').append(line);
      }
      $('voice-install').hidden = ready('speech') || models.speech.status === 'downloading';
      $('voice-install').textContent = models.speech.error ? '修复语音模型' : '下载语音模型（约 486 MB）';
      if (!session) {
        if (!supported) say('请通过受信任的 HTTPS 入口打开，并使用支持麦克风录音的浏览器。');
        else if (!ready('speech')) say(models.speech.error || '请先下载语音模型。下载期间可以继续打字。');
        else if (!hasSerena) say('Serena 暂不可用，可继续打字或口述。');
        else say('可以询问通信知识，或选择图片提问。');
      }
      $('model-link').textContent = '语音模型';
      if (downloading) {
        $('voice-assets').open = true;
        $('model-link').textContent = '查看模型下载进度';
        poll = setTimeout(() => refresh(), 1600);
      }
      sync();
    } catch (e) {
      if (tag !== revision) return;
      if (e.code === 404) { $('voice').hidden = true; sync(); return; }
      $('voice').hidden = false; say('模型状态读取失败，稍后自动重试。');
      if (state.ready) poll = setTimeout(() => refresh(), 5000);
    }
  }

  function release(s) {
    closeMonitor(s.carry);s.carry=null;
    clearInterval(s.timer);
    if (s.rec && s.rec.state !== 'inactive') s.rec.stop();
    s.rec = null;
    s.stream?.getTracks().forEach(t => t.stop()); s.stream = null;
    s.input?.disconnect(); s.input = null;
  }
  function silence(s) {
    stopMonitor(s);
    window.deepUI.cancel(s.dialog);s.dialog=null;
    if (s.source) {
      s.source.onended = null;
      try { s.source.stop(); } catch (_) {}
      s.source.disconnect(); s.source = null;
    }
    s.cancelAudio?.(); s.cancelAudio = null;
  }
  function end(message = '对话已结束。') {
    const s = session;
    if (!s) return;
    session = null; serial++; s.turn++;
    if(s.live)window.liveUI.cancelVoice();
    s.abort?.abort(); release(s); silence(s);
    s.context?.close().catch(() => {});
    const last = $('voice-turns').lastElementChild?.querySelector('.a');
    if (!s.draft && last?.classList.contains('qa-wait')) window.deepUI.show(last,'对话已结束，未接收回答。');
    say(message); updateControls();
  }
  function phase(s, value, text) { s.phase = value; say(text); sync(); }
  function failure(s,n,e) {
    if (!current(s,n)) return;
    const message = e.name === 'NotAllowedError' ? '请在浏览器中允许麦克风和音频播放，然后重试。' :
      e.name === 'NotFoundError' ? '未找到麦克风，请连接后重试。' :
      e.name === 'AbortError' ? '处理超时，请重试。' : e.message || '语音处理失败，请重试。';
    if (s.draft) { end(message + ' 原草稿已保留。'); return; }
    release(s); silence(s);
    if(s.live)window.liveUI.busy(false);
    phase(s,'paused',message);
  }
  async function request(s,n,path,body,wav=false) {
    if (!current(s,n)) throw new DOMException('结束','AbortError');
    const abort = s.abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), path.endsWith('transcribe') ? 630000 : 165000);
    const upload = body instanceof File;
    try {
      const response = await fetch(path,{method:'POST',signal:abort.signal,
        headers:{'X-Token':token,...(upload ? {'Content-Type':'application/octet-stream',
          'X-Filename':encodeURIComponent(body.name)} : {'Content-Type':'application/json'})},
        body:upload ? body : JSON.stringify(body)});
      if (response.status === 401) { state.ready = false; $('access').hidden = false; updateControls(); }
      if (!response.ok) {
        const info = await response.json().catch(() => ({}));
        throw new Error(info.detail || '服务请求失败，请重试。');
      }
      const result = await (wav ? response.arrayBuffer() : response.json());
      if (!current(s,n)) throw new DOMException('结束','AbortError');
      return result;
    } finally { clearTimeout(timer); }
  }
  function base64(blob) {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(new Error('无法读取录音。'));
      reader.readAsDataURL(blob);
    });
  }
  function pureClass(q) {
    const v = q.replace(/[\s，。？！,.?!、]/g,'').replace(/^(请问|帮我看看|请帮我识别一下|请)/,'');
    const ask=v.replace(/^(?:请|能否|能不能|麻烦|帮我|给我|帮忙|我想知道|告诉我)+/,'').replace(/(?:吗|呢|呀|吧|啊)$/,'');
    if(!/为什么|为何|依据|解释|特征|比较|区别|连续|突发|描述|原因|怎么|如何|原理|数量|有几个|干扰|用户数/.test(ask)){
      const target=/(信号|制式|类型|类别|种类|协议|无线标准|无线网络|wifi|wlan|802\.?11|5g|蓝牙|频谱|波形)/i;
      const classify=/(识别|判断|辨别|分辨|分析|看看|这是|是什么|哪种|哪一|属于|类型|类别|种类|制式|协议|是啥|什么|是不是)/;
      if(target.test(ask)&&classify.test(ask)&&!/(星座|编码|调制|功率|时长|数据量|速率|干扰|优缺点|用途|厂家|用户|信噪比|数量|方向|频点|位置|参数设置|有多少个)/.test(ask) &&
         (!/带宽|频率|多少|赫兹/.test(ask)||/类型|制式|类别|哪种|什么信号/.test(ask)))return true;
    }
    if (/为什么|为何|依据|解释|特征|比较|区别|连续|突发|描述|分析|怎么|如何|带宽|多少|原因/.test(v)) return false;
    return /^(?:这张图中?的?|这个|该|这|它|他|图中|图片中|这里|上面)?(?:信号|频谱图?|波形|图片)?(?:是|属于|为)?(?:什么|哪种|哪个|哪一类|哪个类型的|哪一种)(?:类型的?|类别的?|种类的?)?(?:信号|无线制式|通信制式|制式|通信标准|类型|类别|信号制式|调制制式)(?:呢|啊|呀|吗)?$/.test(v) ||
      /^(?:这|这个|该|图中|这张图的)?信号(?:属于|是)(?:哪一类|哪种|什么)(?:呢|呀)?$/.test(v) ||
      /^(?:识别|判断)(?:一下)?(?:这张图的|这个|该)?信号(?:类型|制式)?$/.test(v);
  }
  function prompt(q, previous) {
    if (len(q)>500) throw new Error('本轮超过 500 字，请分成较短的问题。');
    const instruction = '请用中文完整回答当前问题，说明图中可见的依据。图像不足以判断的内容请明确说明，不要推测。';
    const question = '当前问题：'+q+(/[?？。！!]$/.test(q) ? '' : '？')+instruction;
    if (len(question)>500) return q;
    let context = '';
    if (previous) {
      const p = '先前模型回答（未经核实）：';
      const budget = 500-len(question+p);
      if (budget > 16) {
        const last = '上轮问题：'+short(previous.q,Math.min(60,Math.floor(budget/3)));
        const conclusion = previous.answer.replace(/^模型判断[，,]?/,'').replace(/\s+/g,' ');
        context = last+p+short(conclusion,Math.min(100,budget-len(last)-1))+'\n';
      }
    }
    return context+question;
  }
  function mark(event,s,n) {
    window.dispatchEvent(new CustomEvent('rf-voice-stage',{detail:{event,session:s.id,turn:n,at:performance.now()}}));
  }
  function recordTurn(s,q) {
    const node = element('article', undefined, 'turn');
    const number = element('span', String(++s.count).padStart(2,'0'), 'num mono');
    const content = element('div', undefined, 'conversation');
    node.append(number,content);
    content.append(element('strong', q, 'q'));
    const reply = element('p','正在分析…');
    reply.className = 'a'; window.deepUI.wait(reply,'正在分析…'); content.append(reply); $('voice-turns').append(node);
    $('count').textContent = s.count + ' 轮';
    $('voice-turns').scrollTop = $('voice-turns').scrollHeight;
    if(s.rawText&&s.rawText!==q){
      const speechInfo=element('details',undefined,'qa-refs');
      speechInfo.append(element('summary','原始转写'),element('div',s.rawText,'sub'));content.append(speechInfo);
    }
    return {node:content,reply};
  }
  async function answer(s,n,q) {
    const started=performance.now();
    let choice;
    if(s.live){
      choice=await window.liveUI.resolve(q,s.candidate);
      if(!current(s,n))return;
      s.image=choice.snap?.id;
    }
    if(!s.live)choice={entry:s.entry,general:window.deepUI.general(q)};
    if(!state.mock)return deepAnswer(s,n,q,choice,started);
    if(!s.image)throw Error('当前没有图片，请先选择图片或询问通信知识。');
    const mode = choice?.mode || (pureClass(q) ? 'auto' : 'question');
    const question = mode === 'auto' ? null : prompt(q,s.live ? choice.previous : s.last);
    s.retryParts=null;
    const {node,reply} = recordTurn(s,q);
    if(s.live)window.liveUI.stamp(node,choice);
    phase(s,'infer','正在分析 · '+q);
    try {
      const batch = await request(s,n,'/api/infer',{ids:[s.image],mode,question,...modelRequest(mode),voice:true});
      const row = batch.results?.[0];
      if (!row?.ok || row.id !== s.image || row.mode !== mode || !row.answer)
        throw new Error(row?.error || '没有收到有效回答。');
      const original = row.answer.trim();
      node.dataset.mode = mode;
      node.dataset.ms = row.dur_ms;
      if(s.live)window.liveUI.verify(row,choice);else if(mode === 'auto') showClassification(row);
      const raw = element('details');
      raw.append(element('summary','模型原答 · '+mode),element('pre',original)); node.append(raw);
      let text = original.replace(/[*#_]/g,'').trim();
      if (mode === 'auto') text = s.live ? window.liveUI.explain(row,choice) : '模型判断这张图更像'+(labels[text.toLowerCase()] || text)+'。';
      else {
        if (!/[\u3400-\u9fff]/.test(text)) {
          phase(s,'infer','正在本地翻译…');
          text = (await request(s,n,base+'translate',{text,direction:'en-zh'})).text;
          if (!/[\u3400-\u9fff]/.test(text)) throw new Error('未获得中文译文，请查看模型原答。');
        }
        text = '模型判断，'+text;
      }
      s.last = {q,answer:text};
      if(s.live)window.liveUI.remember(choice,s.last,batch);
      window.deepUI.show(reply,text); s.pending = text;
      updatePanel(); $('voice-turns').scrollTop = $('voice-turns').scrollHeight;
      mark('answer',s,n);
      await play(s,n,text);
    } catch(e) {
      if (current(s,n) && reply.textContent === '正在分析…') window.deepUI.show(reply,e.message);
      throw e;
    }
  }

  // Serialize synthesis and playback separately so the next clip can be prepared
  // during the current one. Every callback belongs to exactly one conversation turn.
  async function deepAnswer(s,n,q,choice,startTime){
    s.pending=null;s.retryParts=null;
    const {node,reply}=recordTurn(s,q);
    if(s.live)window.liveUI.stamp(node,choice);
    node.dataset.mode='question';
    phase(s,'infer','正在思考…');
    const ctrl=s.dialog=new AbortController();
    let started=false,failed=-1;
    let loaded=Promise.resolve(),played=Promise.resolve();
    const parts=[],alive=()=>current(s,n);
    function push(fragment){
      if(!alive())return;
      for(const part of splitSpeech(spokenText(fragment))){
        const index=parts.push(part)-1;
        const audio=loaded=loaded.then(async()=>{
          if(!alive()||failed>=0)return null;
          const bytes=await request(s,n,baseURL+'serena',{text:part},true);
          if(!alive())return null;
          const buf=await s.context.decodeAudioData(bytes);
          if(!buf.length)throw Error('empty');
          return buf;
        }).catch(()=>null);
        played=played.then(async()=>{
          const buf=await audio;
          if(!alive()||failed>=0)return;
          if(!buf){failed=index;return}
          if(!started){started=true;phase(s,'play','Serena 正在播报');watch(s,n)}
          await audioBuffer(s,n,buf);
        }).catch(()=>{if(alive()&&failed<0)failed=index});
      }
    }
    const baseURL='/api/knowledge/';
    try{
      const {text,row,batch,status}=await window.deepUI.respond({q,choice,node,reply,controller:ctrl,valid:alive,push,started:startTime});
      if(!alive())return;
      if(status==='complete')s.last={q,answer:text};s.pending=text;
      if(status==='complete'&&s.live&&row)window.liveUI.remember(choice,s.last,batch);
      mark('answer',s,n);updatePanel();
      if(!started)phase(s,'play','正在准备 Serena 语音…');
      await played;
      if(!alive())return;
      if(failed>=0){s.retryParts=parts.slice(failed);throw Error('语音暂不可用，文字已保留。请点“重试播报”。')}
      mark('speechEnd',s,n);
      await afterSpeech(s,n);
    }catch(e){
      if(alive()&&reply.classList.contains('qa-wait'))window.deepUI.show(reply,e.message);
      throw e;
    }finally{if(s.dialog===ctrl)s.dialog=null}
  }


  async function play(s,n,text) {
    if (!current(s,n)) return;
    phase(s,'play','正在准备 Serena 语音…');
    watch(s,n);
    await serena(s,n,text);
    if(current(s,n))await afterSpeech(s,n);
  }
  async function afterSpeech(s,n) {
    if(!current(s,n))return;
    s.playbackEnd=performance.now();
    s.playbackText=spokenText(s.pending || s.last?.answer || '');
    s.pending=null;
    stopMonitor(s);sync();
    await new Promise(resolve=>setTimeout(resolve,140));
    if(current(s,n))listen(s);
  }

  function playbackTail(s, text) {
    const elapsed = s.speechOnset - s.playbackEnd;
    if (!(elapsed >= 0 && elapsed < 1100)) return false;
    const norm = v => v.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
    const heard = norm(text);
    return heard.length >= 4 && norm(s.playbackText || '').endsWith(heard);
  }
  async function finish(s,n,rec,chunks,duration) {
    if (!current(s,n)) return;
    try {
      const blob = new Blob(chunks,{type:rec.mimeType || chunks[0]?.type});
      if (!blob.size) throw new Error('未录到音频，请重新说话。');
      if (blob.size > 8*1024*1024 || duration>300000) throw new Error('录音超出 5 分钟或 8 MiB，请缩短。');
      const data = await base64(blob);
      const result = await request(s,n,base+'transcribe',{type:blob.type,data,durationMs:duration,conversation:!s.draft,asr_model:asrChoice.value});
      const rawText = result.text.trim();
      const q = s.draft ? rawText : rawText.replace(/无[线限]局[域遇]?网/g,'无线局域网')
        .replace(/无限(?=信号|网络|通讯|通信|局域网)/g,'无线').replace(/贷宽|代宽/g,'带宽').replace(/(信号|无线|协议|通信)的?(?:致失|制试|制式儿)/g,'$1制式')
        .replace(/八[零〇]二[点.](?:一一|十一)\s*([aAnN]|[aA]\s*[cC])(?![a-zA-Z])/g,(_,v)=>'802.11'+v.replace(/\s/g,'').toLowerCase());
      s.rawText=rawText;
      if (s.draft) {
        if (!q) return end('没有识别到语音，原草稿已保留。');
        const box = $('question'), before = box.value;
        box.value = before + (before && !before.endsWith('\n') ? '\n' : '') + q;
        box.dispatchEvent(new Event('input')); end('转写已追加，编辑完成后点击发送。'); box.focus();
      } else if (!q || !/[\p{L}\p{N}]/u.test(q) || playbackTail(s,q)) listen(s);
      else { mark('transcript',s,n); await answer(s,n,q); }
    } catch(e) { failure(s,n,e); }
  }
  async function listen(s) {
    if(s.live&&!s.draft){window.liveUI.busy(false);s.candidate=null;s.onset=null;}
    const n = ++s.turn;
    try {
      if (state.mock && !s.draft && !s.live && !s.image && s.entry) {
        phase(s,'upload','正在上传本次对话的图片…');
        s.image = (await request(s,n,'/api/upload',s.entry.file)).id;
        if (!s.image) throw new Error('图片上传失败。');
      }
      if (!current(s,n)) return;
      phase(s,'allow','正在打开麦克风，请稍候…');
      const stream=s.carry?.dest.stream || await navigator.mediaDevices.getUserMedia(constraints);
      if (!current(s,n)) { stream.getTracks().forEach(t => t.stop()); return; }
      s.stream = stream;
      const mimeType = ['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus','audio/webm']
        .find(t => MediaRecorder.isTypeSupported(t));
      if (!mimeType) throw new Error('浏览器不支持所需录音格式。');
      const rec = s.rec = new MediaRecorder(stream,{mimeType,audioBitsPerSecond:32000});
      const chunks = [];
      let duration = 0, stopped = false, active = false, hits = 0, quiet = .003, last = 0;
      const start = performance.now();
      const stop = () => {
        if (stopped || !current(s,n) || rec.state === 'inactive') return;
        stopped = true; duration = Math.max(1,Math.round(performance.now()-start));
        phase(s,'transcribe','正在转写…'); release(s); sync();
      };
      s.stop = stop;
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        if (stopped) finish(s,n,rec,chunks,duration);
        else if (current(s,n) && s.rec === rec) failure(s,n,new Error('录音意外中断。'));
      };
      rec.onerror = () => { if (s.rec === rec) failure(s,n,new Error('录音失败，请重新开始。')); };
      const analyser = s.context.createAnalyser(); analyser.fftSize = 2048;
      const wave = new Float32Array(analyser.fftSize);
      s.input = s.context.createMediaStreamSource(stream); s.input.connect(analyser);
      rec.start(500);
      phase(s,'listen',s.draft?'可以说话了 · 点击停止并转写':'可以说话了 · 说完自动提交');
      mark('listen',s,n);
      s.timer = setInterval(() => {
        if (!current(s,n) || stopped) return;
        const now = performance.now();
        if (now-start >= 298000) {
          if (s.draft || active) stop();
          else { release(s); listen(s); }
          return;
        }
        if (s.draft) return;
        analyser.getFloatTimeDomainData(wave);
        let energy = 0;
        for (const v of wave) energy += v*v;
        const rms = Math.sqrt(energy/wave.length);
        if (rms > Math.max(.009,quiet*2.9)) {
          if(s.live && !hits && !active)s.onset=s.carry?.seen || window.liveUI.seen();
          if (++hits>=3 && !active) {
            active=true;
            s.speechOnset=now;
            if(s.live)s.candidate=window.liveUI.speech(s.onset);
          }
          last = now;
        } else {
          hits = Math.max(0,hits-1);
          if (!active) quiet = .97*quiet+.03*Math.min(rms,.025);
          if (active && now-last>=Number(pause.value)) {
            window.dispatchEvent(new CustomEvent('rf-voice-stage',{detail:{event:'endSpeech',session:s.id,turn:n,at:last}}));
            stop();
          }
        }
      },40);
    } catch(e) { failure(s,n,e); }
  }
  function unlock(s) {
    s.context ||= new (window.AudioContext || window.webkitAudioContext)();
    s.context.resume().catch(() => {});
    const src = s.context.createBufferSource();
    src.buffer = s.context.createBuffer(1,1,s.context.sampleRate);
    src.connect(s.context.destination); src.start();
  }
  function begin(draft) {
    const live=!!window.liveUI?.active();
    if (session || !ready('speech') || (!draft && !hasSerena) || (!draft && (live ? !window.liveUI.canAsk() : (!selectedEntry && state.mock)))) return;
    const s = session = {id:++serial,turn:0,count:$('voice-turns').childElementCount,entry:live?null:selectedEntry,draft,live};
    if (!draft && !live) {
      logFile = s.entry; $('voice-file').textContent = s.entry?.file.name||'通信知识';
      if(!s.count)startConversation();
      $('voice-log').hidden = false;
    }
    updateControls();
    try { unlock(s); listen(s); if(!draft)preheat(); } catch(e) { failure(s,s.turn,e); }
  }
  $('dictate').onclick = () => {
    if (session?.draft) return session.stop();
    if (state.mode !== 'question') {state.mode = 'question'; renderModes();}
    begin(true);
  };
  $('dict-cancel').onclick = () => end('已取消口述，原草稿已保留。');
  $('voice-start').onclick = () => begin(false);
  $('voice-end').onclick = () => end();
  $('voice-interrupt').onclick = () => {
    const s = session;
    if(!s||s.draft||!['play','infer','transcribe'].includes(s.phase))return;
    if(s.phase==='infer'){
      const last=$('voice-turns').lastElementChild?.querySelector('.a');
      if(last?.classList.contains('qa-wait'))window.deepUI.show(last,'已打断');
    }
    ++s.turn; s.abort?.abort(); silence(s); s.pending = null;listen(s);
  };
  $('voice-resume').onclick = () => {
    const s = session;
    if (s?.phase !== 'paused') return;
    unlock(s);
    if (s.pending) {
      if(s.live)window.liveUI.busy(true);
      const n = ++s.turn;
      play(s,n,s.pending).catch(e => failure(s,n,e));
    } else listen(s);
  };
  $('voice-install').onclick = () => refresh('speech');
  $('work-views').addEventListener('click',e => {
    if (e.target.closest('button')?.dataset.view !== 'upload') end();
  });
  window.addEventListener('pagehide',() => end());
  window.addEventListener('rf-connected',() => refresh());
  window.addEventListener('hashchange', () => { if(location.hash && location.hash !== '#upload') end(); });
  window.voiceUI = {end,prompt,pureClass,active:() => !!session,talking:() => !!session && !session.draft,sync};
  if (state.ready) refresh();
})();
