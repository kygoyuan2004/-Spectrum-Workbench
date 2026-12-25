'use strict';
(() => {
  const session=Array.from(crypto.getRandomValues(new Uint8Array(6)),v=>v.toString(16).padStart(2,'0')).join('');
  const names={idle:'等待接收',opening:'正在连接设备',warming:'等待稳定新帧',switching:'切换中',
    stopped:'演示已停止',stopping:'正在停止',stale:'数据已过期',fault:'接收故障',unconfirmed:'停止未确认',
    running:'正在接收',offline:'连接中断',loading:'正在读取频谱',weak:'信号不足'};
  const fmt=t=>new Date(t*1000).toLocaleTimeString('zh-CN',{hour12:false});
  const port=f=>/^RX(?:[0-9]|1[0-5])$/.test(f?.channel)?f.channel:'接收端';
  const tag=f=>port(f)+' · 第 '+f.sequence+' 帧 · '+fmt(f.rx_time);
  const mhz=n=>+(n/1e6).toFixed(3);
  let on=false, epoch=0, shown=null, phase='idle', timer, sent=false, pinned=null, draft='';
  let offline, liveTurns=[], requestAbort, picker=null, pulse, talking=false, serial=0, turn=0, viewURL;
  let loadedURL=null,deepCtrl,older=null,conversation=0;
  const sameFrame=(a,b)=>!!a&&!!b&&a.session_id===b.session_id&&a.generation===b.generation&&
    a.channel===b.channel&&a.frame_id===b.frame_id&&a.sha256===b.sha256;
  const rate=$('live-rate');
  const rateKey='rfgpt-live-rate';
  try {
    const saved=localStorage.getItem(rateKey);
    if(Array.from(rate.options).some(option=>option.value===saved))rate.value=saved;
  } catch (_) {}
  let nextDue=0, legacy=false, displayRate='正在测速';
  const displayTimes=[];
  function noteDisplay(){
    const now=performance.now();
    displayTimes.push(now);
    while(displayTimes.length>2 && displayTimes[1]<now-4000)displayTimes.shift();
    const elapsed=now-displayTimes[0];
    return elapsed>=1000?((displayTimes.length-1)*1000/elapsed).toFixed(1)+' FPS':'正在测速';
  }
  $('live-session').textContent='会话 '+session;
  const supported=!!window.crypto.subtle;
  const ageMs=()=>shown ? performance.now()-shown.loaded+shown.age : Infinity;
  const fresh=()=>on && phase==='running' && shown && ageMs()<3000 && shown.frame.quality==='ok';
  const canAsk=()=>Boolean(!sent && (fresh()||pinned||!state.mock));
  const active=()=>on;
  const body=(data)=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const hash=async blob=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),
      v=>v.toString(16).padStart(2,'0')).join('');
  const key=f=>({session_id:f.session_id,generation:f.generation,frame_id:f.frame_id,sha256:f.sha256});
  const emit=(stage,f)=>window.dispatchEvent(new CustomEvent('rf-live-stage',{detail:{stage,...key(f),sequence:f.sequence,at:performance.now()}}));

  // shown follows the receiver. A displayed constellation and all its values
  // come from one decoded preview. Locking promotes just that frame to a snapshot.
  let viewMode='tf', held=null, locked=null, previewCtrl=null, previewDue=0, phyUrl=null;
  let manualBatch=null, analyzing=false;
  let snapshots=new WeakMap();
  const sameSource=(a,b)=>!!a&&!!b&&a.session_id===b.session_id&&a.generation===b.generation&&
    a.channel===b.channel&&a.fs_hz===b.fs_hz&&a.center_hz===b.center_hz;
  const elapsedMs=view=>performance.now()-view.loaded+view.age;
  function visibleView(){
    return locked || (viewMode==='tf'?shown:held?.view);
  }
  function seen(){
    const view=visibleView();
    return on&&phase==='running'&&view?.frame.quality==='ok'&&(locked||elapsedMs(view)<8000)?view:null;
  }
  function clearGraphic(message){
    if(phyUrl)URL.revokeObjectURL(phyUrl);
    phyUrl=null;
    $('phy-axis').hidden=true;
    $('phy-axis').textContent='';
    $('phy-spectrum').removeAttribute('src');
    $('phy-record').textContent=message;
    $('phy-values').replaceChildren();
    $('phy-scatter').hidden=$('phy-spectrum').hidden=true;
    $('phy-message').textContent=message;
    $('phy-message').hidden=false;
    $('phy-refresh-hint').textContent='';
  }
  function discardPhy(message='等待有效接收帧'){
    previewCtrl?.abort();
    previewCtrl=null;
    held=locked=manualBatch=null;
    previewDue=0;
    clearGraphic(message);
    if(on)window.analysisUI.live(null);
  }
  function scatter(phy){
    const cv=$('phy-scatter'),ct=cv.getContext('2d'),n=cv.width;
    const span=Math.max(1.25,...phy.points.flat().map(Math.abs))*1.12;
    const xy=v=>n*(.5+.43*v/span);
    ct.fillStyle='#fafaf9';ct.fillRect(0,0,n,n);
    ct.lineWidth=1.5;ct.font='22px sans-serif';ct.textAlign='center';
    for(const v of [-1,-.5,0,.5,1]){
      ct.strokeStyle=v===0?'#979b9c':'#dededb';ct.beginPath();
      ct.moveTo(xy(v),.065*n);ct.lineTo(xy(v),.935*n);ct.moveTo(.065*n,xy(v));ct.lineTo(.935*n,xy(v));ct.stroke();
      if(Math.abs(v)===1){ct.fillStyle='#666';ct.fillText(String(v),xy(v),n*.98);ct.fillText(String(-v),n*.045,xy(v)+7)}
    }
    ct.fillStyle='#555';ct.fillText('I',n*.97,n*.54);ct.fillText('Q',n*.53,n*.045);
    ct.fillStyle='rgba(26,32,34,.6)';
    for(const [i,q] of phy.points){ct.beginPath();ct.arc(xy(i),xy(-q),2.8,0,2*Math.PI);ct.fill()}
  }
  function presentPhy(record){
    const f=record.frame,m=f.measure||{},p=m.phy;
    $('phy-record').textContent=(locked?'已锁定 · ':'')+tag(f);
    if(phyUrl)URL.revokeObjectURL(phyUrl);
    phyUrl=null;
    $('phy-spectrum').hidden=viewMode!=='both';
    if(viewMode==='both'){
      phyUrl=URL.createObjectURL(record.view.blob);
      $('phy-spectrum').src=phyUrl;
      $('phy-spectrum').alt=tag(f)+' 的接收时频图';
    }else $('phy-spectrum').removeAttribute('src');
    const xs=m.x_ms,ys=m.y_hz;
    const axis=$('phy-axis');
    axis.hidden=viewMode!=='both'||xs?.length!==2||ys?.length!==2;
    if(!axis.hidden)axis.textContent='时间 → '+xs[0].toFixed(2)+' 至 '+xs[1].toFixed(2)+' ms　频偏 ↓ '+(ys[0]/1e6).toFixed(1)+' 至 '+(ys[1]/1e6).toFixed(1)+' MHz';
    const windowMs=p?.rx_window_ms??m.rx_window_ms;
    const note=['频谱窗口 '+(1000*f.n_samples/f.fs_hz).toFixed(2)+' ms'];
    if(Number.isFinite(windowMs))note.push('同次接收 '+Number(windowMs.toFixed(3))+' ms');
    if(Number.isFinite(p?.offset_ms)){
      const offset=p.offset_ms.toFixed(3);
      note.push(Number.isFinite(p.delta_ms)?'解调区间 '+offset+'–'+(p.offset_ms+p.delta_ms).toFixed(3)+' ms':'数据包起点 '+offset+' ms');
    }
    $('phy-refresh-hint').textContent=note.join(' · ');
    const verified=p?.family==='wlan'?p.proof==='payload_crc':
      ['nr','lte'].includes(p?.family)&&p.proof==='reference_tb_crc';
    const valid=verified&&!!p?.points?.length&&Number.isFinite(p.evm_pct);
    $('phy-scatter').hidden=!valid;
    $('phy-message').hidden=valid;
    const missing=m.wlan?.proof==='signal_crc'?'仅包头校验通过，等待完整载荷。':'本帧未取得通过校验的星座点。';
    $('phy-message').textContent=record.message||p?.reason||missing;
    $('phy-values').replaceChildren();
    if(!valid)return;
    scatter(p);
    const rows=[
      ['数据字段',p.field],
      ['接收依据',p.proof==='payload_crc'?'载荷 CRC 通过':'参考配置 · CRC 通过'],
      ['调制方式',p.modulation||'未确认'],
      ['RMS EVM',p.evm_pct.toFixed(4)+'%'],
      ['符号数',String(p.symbols)]
    ];
    if(Number.isFinite(p.snr_db))rows.push(['训练序列 SNR 估计',p.snr_db.toFixed(2)+' dB']);
    if(p.reference)rows.push(['EVM 参考',p.reference]);
    for(const [label,value] of rows){
      const line=document.createElement('div');
      line.append(element('dt',label),element('dd',value));
      $('phy-values').append(line);
    }
  }
  function showAnalysis(record){
    window.analysisUI.live(record.frame,record.analysis);
    const badge=$('analysis-object');
    const caption=element('span',(locked?'已锁定':'预览')+' · '+badge.textContent);
    caption.title=caption.textContent+(locked?'，综合分析和星座图使用此快照。':'，参数按帧刷新，点击“开始分析”可锁定当前画面。');
    badge.replaceChildren(caption);
  }
  function showRecord(record){
    held=record;
    if(viewMode!=='tf')presentPhy(record);
    showAnalysis(record);
  }
  // Only one decoder request at a time. Intermediate frames are never queued
  // or uploaded to the archive. A stale or cancelled reply cannot repaint.
  async function preview(view){
    if(!view||locked||previewCtrl||!fresh()||performance.now()<previewDue)return;
    const ctrl=previewCtrl=new AbortController();
    previewDue=performance.now()+1000;
    const timeout=setTimeout(()=>ctrl.abort(),6500);
    const valid=()=>on&&!locked&&previewCtrl===ctrl&&sameSource(shown?.frame,view.frame);
    try{
      const result=await api('/api/live/preview',{...body(key(view.frame)),signal:ctrl.signal});
      if(!valid()||ctrl.signal.aborted||elapsedMs(view)>=8000)return;
      if(!sameFrame(result.frame,view.frame)||result.sha256!==view.frame.sha256)throw Error('解调记录与接收帧不一致。');
      showRecord({view,frame:result.frame,analysis:result.analysis});
    }catch(e){
      if(valid())showRecord({view,frame:view.frame,message:ctrl.signal.aborted?'解调超时，正在获取新帧。':e.message});
    }finally{
      clearTimeout(timeout);
      if(previewCtrl===ctrl){previewCtrl=null;paint()}
    }
  }
  function phyNext(view){
    if(locked)return;
    if(view.frame.quality!=='ok'){
      previewCtrl?.abort();
      previewCtrl=null;
      showRecord({view,frame:view.frame,message:'本帧接收证据不足，等待有效信号。'});
      return;
    }
    if(!held||held.frame.quality!=='ok'||elapsedMs(held.view)>=8000)
      showRecord({view,frame:view.frame,message:'正在解调当前帧…'});
    preview(view);
  }
  function showSpectrum(view,decodedURL){
    if(loadedURL)URL.revokeObjectURL(loadedURL);
    loadedURL=decodedURL||URL.createObjectURL(view.blob);
    $('photo').src=loadedURL;
    $('photo').alt='时频图 '+tag(view.frame);
    $('plot').hidden=$('zoom').hidden=false;
    $('live-empty').hidden=true;
  }
  function follow(){
    discardPhy();
    if(shown){
      showSpectrum(shown);
      refreshAge();
      if(shown)phyNext(shown);
    }
    paint();
  }
  function lock(view){
    if(!view||!on||ageMs()>=3000||!sameSource(view.frame,shown?.frame))return Promise.resolve(null);
    if(locked===view)return pin(view);
    previewCtrl?.abort();
    previewCtrl=null;
    locked=view;
    manualBatch=null;
    showSpectrum(view);
    refreshAge();
    const record=held?.view===view?held:{view,frame:view.frame,message:'正在解调锁定帧…'};
    showRecord(record);
    paint();
    return pin(view).then(data=>{
      if(locked!==view||!on)return data;
      if(data?.snap)showRecord({view,frame:data.snap.frame,analysis:data.snap.analysis});
      else{
        const message=data?.failure||'锁定失败，请重新选择接收帧。';
        notify(message);
        follow();
      }
      return data;
    });
  }
  function setView(mode){
    viewMode=mode;
    document.body.classList.toggle('phy-inspect',on&&mode!=='tf');
    $('phy-panel').hidden=!on||mode==='tf';
    for(const b of $('phy-tabs').querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',String(b.dataset.mode===mode));
    if(mode==='tf'){
      if(shown)showSpectrum(locked||shown);
      resize();
    }else if(held)presentPhy(held);
    refreshAge();
    paint();
  }
  for(const b of $('phy-tabs').querySelectorAll('[data-mode]'))b.onclick=()=>setView(b.dataset.mode);
  $('phy-follow').onclick=()=>{if(locked)follow()};
  $('phy-lock').onclick=()=>lock(seen());
  $('phy-relock').onclick=()=>{if(fresh())lock(shown)};

  function ping(){
    api('/api/live/busy',body({session,turn,busy:talking,serial:++serial})).catch(()=>{});
  }
  function busy(flag){
    if(flag===talking)return;
    talking=flag;clearInterval(pulse);
    if(flag){turn++;pulse=setInterval(ping,1400)}
    ping();
  }
  function cancelVoice(){
    if(picker)picker();
    busy(false);
  }
  function clearFrame(next){
    if(analyzing){
      deepCtrl?.abort();
      deepCtrl=null;
      analyzing=sent=false;
      busy(false);
    }
    discardPhy(names[next]||'等待接收帧');
    displayTimes.length=0;
    nextDue=0;
    phase=next;shown=null;
    $('plot').hidden=$('zoom').hidden=true;
    $('photo').removeAttribute('src');
    if(loadedURL)URL.revokeObjectURL(loadedURL);
    loadedURL=null;
    $('live-empty').hidden=false;
    $('live-status').textContent=names[next]||'暂无有效数据';
    $('live-hint').textContent=next==='offline'?'已暂停接收，连接恢复后自动更新。':
      next==='switching'||next==='warming'?'收到连续 3 个有效窗口后恢复显示。':
      next==='unconfirmed'||next==='fault'?'请在 92 上查看演示控制面板。':
      next==='stale'?'已超过 3 秒没有新帧。仍可追问已锁定的快照。':
      next==='loading'?'正在核对图像与帧号。':'请在 92 的演示控制面板开始收发。';
    $('filename').textContent='接收端 · '+(names[next]||'等待接收');
    $('facts').textContent='刷新上限 '+rate.value+' FPS';
    $('coords').textContent='';
    $('live-info').textContent='采集时刻、中心频率与采样率将在接收后显示';
    $('cursor').hidden=true;
    window.voiceUI.sync();
  }
  function refreshAge(){
    if(!on||!shown)return;
    if(ageMs()>=3000){clearFrame('stale');return}
    const f=(visibleView()||shown).frame;
    const age=locked?'已锁定':(elapsedMs(visibleView()||shown)/1000).toFixed(1)+' s 前';
    $('filename').textContent=tag(f)+(innerWidth<=640?'':' · '+age);
    const fps=locked?'已锁定':displayRate;
    $('live-info').textContent=mhz(f.center_hz)+' MHz 中心频率　'+mhz(f.fs_hz)+' MS/s　'+
      (1000*f.n_samples/f.fs_hz).toFixed(2)+' ms 窗口　'+fps+(f.quality!=='ok'?'　信号不足':'');
    if(innerWidth<=640)$('facts').textContent='时间 → ms　频偏 ↓ MHz　'+age;
    else $('facts').textContent='时间 → ms　频偏 ↓ MHz';
  }
  async function poll(version){
    if(!on||version!==epoch)return;
    const ctrl=requestAbort=new AbortController();
    const timeout=setTimeout(()=>ctrl.abort(),2500);
    let delay=300;
    async function get(path){
      const response=await fetch('/api/live/'+path,{headers:{'X-Token':token},cache:'no-store',signal:ctrl.signal});
      if(!response.ok){
        if(response.status===401){$('access').hidden=false;state.ready=false}
        if(response.status===404 && path.startsWith('next/'))legacy=true;
        throw new Error(String(response.status))
      }
      return response;
    }
    try {
      const previous=shown?.frame.frame_id||'first';
      const response=await get(legacy?'status':'next/'+previous);
      // The long poll may have waited a second before a frame existed.
      const started=performance.now();
      let s,blob;
      if(response.headers.get('Content-Type')==='application/octet-stream'){
        const packet=await response.arrayBuffer();
        const size=new DataView(packet).getUint32(0);
        if(!size||size>65536||size+4>=packet.byteLength)throw new Error('帧头校验失败');
        s=JSON.parse(new TextDecoder().decode(new Uint8Array(packet,4,size)));
        blob=new Blob([new Uint8Array(packet,4+size)],{type:'image/png'});
      }else{
        s=await response.json();
      }
      if(!on||version!==epoch)return;
      const f=s.frame;
      if(s.phase!=='running'||!f){
        if(phase!==s.phase||shown)clearFrame(s.phase);
        return;
      }
      if(shown?.frame.frame_id===f.frame_id){delay=legacy?100:0;refreshAge();return}
      if(shown&&!sameSource(shown.frame,f))clearFrame('switching');
      if(!shown && phase!=='loading')clearFrame('loading');
      if(!blob)blob=await (await get('frames/'+encodeURIComponent(f.frame_id))).blob();
      if(!supported || await hash(blob)!==f.sha256)throw new Error('图片校验失败');
      const url=URL.createObjectURL(blob),img=new Image();img.src=url;
      try {
        await img.decode();
        if(img.naturalWidth!==512||img.naturalHeight!==512)throw new Error('时频图尺寸不符');
        await new Promise(r=>requestAnimationFrame(r));
        if(version!==epoch||!on||ctrl.signal.aborted||s.age_ms+performance.now()-started>=3000)return;
        const first=!shown;
        if(!locked&&viewMode==='tf')showSpectrum({frame:f,blob},url);
        $('live-empty').hidden=true;
        shown={frame:f,blob,age:s.age_ms,loaded:started};
        phase='running';
        w=img.naturalWidth;h=img.naturalHeight;
        if(first){zoom=1;moveX=moveY=0}
        if(first)resize();
        displayRate=noteDisplay();
        phyNext(shown);
        refreshAge();
        emit('shown',f);
        window.voiceUI.sync();
        const period=1000/Number(rate.value);
        const now=performance.now();
        if(!nextDue||now-nextDue>period)nextDue=started;
        nextDue+=period;
        delay=Math.max(0,nextDue-now);
      } finally {if(loadedURL!==url)URL.revokeObjectURL(url)}
    } catch(e) {
      if(on && epoch===version){
        clearFrame('offline');
        if(!supported)$('live-hint').textContent='请使用受信任的 HTTPS 入口查看实采。';
        else if(e.message.includes('校验'))$('live-hint').textContent=e.message;
      }
    } finally {
      clearTimeout(timeout);
      if(requestAbort===ctrl)requestAbort=null;
      if(on&&epoch===version)timer=setTimeout(()=>poll(version),delay);
    }
  }
  function axis(px,vertical){
    if(!on||!shown)return;
    const f=(visibleView()||shown).frame,range=vertical?f.measure.y_hz:f.measure.x_ms;
    const v=range[0]+(range[1]-range[0])*px/512;
    return +(v/(vertical?1e6:1)).toFixed(vertical?1:2);
  }
  function choiceKind(q,focus){
    if(focus!=='smart')return focus;
    if(window.deepUI.compare(q))return 'now';
    if(!q||/现在|当前|此刻|最新|重新识别|重新分析|重新看|再看一下|新[帧图]|新信号|换了/.test(q))return 'now';
    if(/刚刚|刚才|上[一张个帧]|之前|前一帧|那[个张帧]|上次|你说|你刚|前面那个/.test(q))return 'prior';
    if(!pinned||!sameSource(shown?.frame,pinned.snap.frame)||(locked&&!sameFrame(locked.frame,pinned.snap.frame)))return 'now';
    if(/这[张个段幅帧里是]|图中|本帧|此帧|此信号|我这|有没有信号|有无信号|没信号/.test(q))return 'now';
    if(/它|他是|为什么|为何|依据|多少带宽|占多宽|特征|特点|带宽|中心频率|占用|调制|编码|连续|突发|采样率|子制式|解释|用户|几个人|多少人/.test(q))return 'prior';
    if(window.voiceUI.pureClass(q))return 'now';
    return 'choose';
  }
  function pin(view){
    if(!view)return Promise.resolve(null);
    const f=view.frame;
    if(snapshots.has(view))return snapshots.get(view);
    if(sameFrame(pinned?.snap.frame,f))return Promise.resolve(pinned);
    emit('lock',f);
    const pending=api('/api/live/snapshot',body(key(f))).then(async snap=>{
      if(!sameFrame(snap.frame,f)||snap.sha256!==f.sha256)throw new Error('锁图校验不一致。');
      const file=new File([view.blob],'capture.png',{type:'image/png'});
      return {snap,blob:view.blob,thumb:await thumbnail(file)};
    }).catch(e=>{
      snapshots.delete(view);
      return {failure:e.message};
    });
    snapshots.set(view,pending);
    return pending;
  }
  function speech(view){
    busy(true);
    const focus=$('target').value;
    return {focus,view,prior:pinned,older,promise:focus!=='prior'?pin(view):null,epoch,conversation};
  }
  function askWhich(candidate){
    return new Promise((resolve,reject)=>{
      const panel=dynamic('要分析哪一帧？');
      let done=false;
      const finish=val=>{
        if(done)return;done=true;picker=null;
        $('dialog').removeEventListener('close',cancel);$('dialog').close();
        if(val)resolve(val);else reject(new Error('已取消本轮。'));
      };
      const cancel=()=>finish(null);
      picker=cancel;$('dialog').addEventListener('close',cancel);
      for(const [v,label,f] of [['now','当前帧',candidate.view?.frame],['prior','追问上一帧',candidate.prior?.snap.frame]]){
        const btn=element('button',undefined,'action');
        btn.append(element('span',label),element('small',f?tag(f):'不可用'));
        btn.disabled=!f;btn.onclick=()=>finish(v);panel.append(btn);
      }
    });
  }
  async function resolve(q,candidate){
    if(window.deepUI.general(q))return {mode:'auto',query:q,general:true,live:true};
    if(!candidate)throw new Error('没有拿到说话开始时的帧，请重新提问。');
    let which=choiceKind(q,candidate.focus);
    if(which==='choose')which=await askWhich(candidate);
    if(which==='now'&&candidate.view&&candidate.epoch===epoch&&candidate.conversation===conversation&&
      sameSource(candidate.view.frame,shown?.frame))lock(candidate.view);
    const data=which==='prior'?candidate.prior:await candidate.promise;
    if(!data)throw new Error(which==='prior'?'上一帧尚未保存，请明确选择当前帧。':'提问时没有有效的新帧，请等待恢复。');
    if(data.failure)throw new Error(data.failure);
    // Classification and receiver evidence share the selected snapshot.
    const mode='auto';
    const compare=window.deepUI.compare(q)&&which==='now';
    const before=sameFrame(data.snap.frame,candidate.prior?.snap.frame)?candidate.older:candidate.prior;
    if(compare&&(!before||sameFrame(data.snap.frame,before.snap.frame)))throw new Error('请先锁定上一帧，再对另一帧发起比较。');
    return {...data,which,mode,query:q,compareWith:compare?before:undefined,previous:which==='prior'?data.last:null};
  }
  function explain(row,choice){
    if(row.analysis?.summary)return row.analysis.summary;
    const f=choice.snap.frame,m=f.measure||{},id=row.answer.trim().toLowerCase(),w=m.wlan||{};
    const name=id==='wlan'?'WLAN 无线局域网':(signals[id]?.[0]||row.answer);
    const verified=['11a','11n','11ac'].includes(w.standard)&&['payload_crc','signal_crc'].includes(w.proof);
    const q=choice.query||'',out=[];
    const features=/特征|特点|特性|描述|解释|分析|连续|持续|活跃|活动|占比|突发|质心|变化|宽窄|稳定|跳频|依据|为什么|为何|怎么看|怎么判断/.test(q);
    if(f.quality==='insufficient')out.push('当前帧信号不足，暂时无法确认制式。');
    else if(m.phy?.family&&m.phy.family!==id)out.push('图像分类为 '+name+'，接收校验指向 '+(signals[m.phy.family]?.[0]||m.phy.family)+'。两路结果待复核。');
    else if(verified&&id!=='wlan')out.push('图像分类为 '+name+'，与 WLAN 协议校验冲突，暂不确认制式。');
    else {
      out.push('当前信号为 '+name+(id==='wlan'?'信号。':' 信号。'));
      if(id==='wlan')out.push(verified?'具体制式符合 IEEE 802.'+w.standard+(w.standard==='11a'?'（非 HT 帧格式）':'')+'。':'WLAN 子制式未确认。');
    }
    const fmt=(v,k)=>Number((v/k).toFixed(6));
    if(Number.isFinite(f.center_hz))out.push('接收中心频率为 '+(f.center_hz>=1e9?fmt(f.center_hz,1e9)+' GHz':fmt(f.center_hz,1e6)+' MHz')+'。');
    if(f.quality==='ok'&&m.bandwidth_hz>0)out.push('实测占用带宽约 '+fmt(m.bandwidth_hz,1e6)+' MHz。');
    if(f.fs_hz>0&&/采样率/.test(choice.query||''))out.push('采样率为 '+fmt(f.fs_hz,1e6)+' MS/s。');
    if(f.quality==='ok'&&features){
      const ms=f.n_samples*1000/f.fs_hz;
      if(Number.isFinite(ms)&&ms>0&&Number.isFinite(m.active_fraction)&&m.active_fraction>=0&&m.active_fraction<=1){
        const ratio=m.active_fraction;
        out.push('在这 '+Number(ms.toFixed(3))+' ms 内，信号活动占比约 '+Number((ratio*100).toFixed(1))+'%'+
          (ratio>=.95?'，几乎连续。':ratio<.7?'，有明显间歇。':'。'));
      }
      if(Number.isFinite(m.centroid_span_hz)&&m.centroid_span_hz>=0)
        out.push('频谱质心变化约 '+mhz(m.centroid_span_hz)+' MHz。');
      if(/依据|为何|为什么|怎么看|怎么判断/.test(q))
        out.push(verified?(w.proof==='payload_crc'?'同帧 WLAN 数据校验通过。':'同帧 WLAN 信令校验通过。'):'大类来自频谱图分类，带宽本身不能确定协议。');
    }
    if(/星座|EVM|调制|MCS|QPSK|QAM/i.test(q)){
      const p=m.phy;
      if(p?.points?.length&&p.family===id){
        out.push(p.field+'，'+(p.proof==='payload_crc'?'载荷 CRC 通过。':'按参考配置解调，传输块 CRC 通过。'));
        if(p.modulation)out.push('该数据字段的调制为 '+p.modulation+'。');
        if(p.mcs!=null)out.push('MCS '+p.mcs+(p.proof==='payload_crc'?' 来自接收信令。':' 为参考配置。'));
        out.push('RMS EVM 约 '+Number(p.evm_pct.toFixed(3))+'%，'+p.reference+'。');
      } else out.push(p?.family&&p.family!==id?'图像分类与接收校验冲突，具体调制待复核。':p?.reason||'本帧没有可核验的均衡数据，调制和 EVM 暂未确认。');
    }
    if(/编码|速率|上下行|上行|下行|信道类型|参考波形/i.test(q))out.push('其他编码、实际速率及方向参数需独立验证。');
    if(/设备型号|什么设备|厂家|品牌|发射机型/.test(q))out.push('仅凭当前接收窗口无法确定发射设备型号。');
    if(/干扰|异常/.test(q))out.push('单帧频谱不足以确认干扰或故障。');
    return out.join('\n');
  }
  function stamp(node,choice){
    if(choice.general){node.prepend(element('div','通信知识 · 不使用频谱帧','live-stamp'));return}
    const f=choice.snap.frame;
    node.dataset.frame=JSON.stringify({channel:port(f),frame_id:f.frame_id,generation:f.generation,sequence:f.sequence,sha256:f.sha256,rx_time:f.rx_time});
    const a=element('div',undefined,'live-stamp'),img=element('img');
    img.src=choice.thumb;img.alt='快照';img.width=img.height=32;
    a.append(img,element('span',(choice.which==='prior'?'追问 · ':'已锁定 · ')+tag(f)));
    if(choice.compareWith){
      const other=choice.compareWith.snap.frame;
      a.append(element('span','对比 '+tag(other)));
      node.dataset.prior=JSON.stringify({frame_id:other.frame_id,sequence:other.sequence,channel:port(other),rx_time:other.rx_time});
    }
    node.prepend(a);
    const m=f.measure;
    if(m.bandwidth_hz!=null){
      const details=element('details',undefined,'live-measure');
      details.append(element('summary','同帧 IQ 估计'),element('div',
        '占用带宽约 '+mhz(m.bandwidth_hz)+' MHz，活动占比约 '+Math.round(m.active_fraction*100)+'%，频谱质心变化约 '+mhz(m.centroid_span_hz)+' MHz。'+
        '使用窗内背景扣除后的 5%–95% 能量范围、分段功率阈值与质心 10%–90% 范围。频率分辨率 '+(m.bin_hz/1000).toFixed(1)+' kHz，未经停发基线校准，弱信号或满带宽时可能偏差较大。'));
      if(m.wlan?.proof)details.append(element('div',m.wlan.proof==='payload_crc'?'接收数据通过 WLAN 载荷 CRC 校验。':'接收数据通过 HT / VHT 信令 CRC 校验。'));
      node.append(details);
    }
    emit('selected',f);
  }
  function verify(row,choice){
    const f=choice.snap.frame;
    if(row.id!==choice.snap.id||!sameFrame(row.snapshot,f))
      throw new Error('结果与锁定帧不匹配，已丢弃。');
    if(row.analysis&&sameFrame(locked?.frame,f)&&held?.view===locked){
      held.analysis=row.analysis;
      showAnalysis(held);
    }
    emit('answer',f);
  }
  function remember(choice,last,batch){
    if(pinned&&!sameFrame(choice.snap.frame,pinned.snap.frame))older=pinned;
    pinned={snap:choice.snap,blob:choice.blob,thumb:choice.thumb,last};
    if(!state.mock){paint();return}
    const row={...batch.results[0],thumbnail:choice.thumb,liveAnswer:last.answer,liveQuestion:last.q};
    const entry={...batch,results:[row],requested_mode:row.mode,created_at:new Date().toISOString()};
    state.history.unshift(entry);state.history=state.history.slice(0,30);
    persistHistory();renderHistory();paint();
  }
  function paint(){
    if(!on)return;
    const has=$('voice-turns').childElementCount;
    const active=!!window.voiceUI?.active(),speaking=!!window.voiceUI?.talking();
    const q=$('question').value.trim(),which=choiceKind(q,$('target').value);
    const general=window.deepUI.general(q);
    const view=seen();
    const enough=general||Boolean(which==='prior'?pinned:which==='choose'?pinned||view:view);
    $('voice-log').hidden=false;
    $('inline-results').hidden=$('empty-state').hidden=true;
    $('count').textContent=has+' 轮';
    $('new-chat').disabled=false;
    $('copy').disabled=!has;
    $('raw').hidden=!has;
    $('export').disabled=!has&&!manualBatch;
    $('job').hidden=true;
    $('composer').hidden=speaking;
    $('question-image').hidden=true;
    $('question-wrap').hidden=false;
    $('question').disabled=sent||speaking;
    $('question').placeholder='询问当前信号，或追问刚才的快照…';
    $('question-count').hidden=!$('question').value;
    let subject=view?tag(view.frame):shown?.frame.quality==='insufficient'?'接收证据不足':'等待有效接收帧';
    if(which==='prior')subject=pinned?(sameFrame(pinned.snap.frame,view?.frame)?'':'上一帧 · ')+tag(pinned.snap.frame):'暂无上一帧';
    if(which==='choose')subject='发送时选择快照';
    $('live-object').textContent=general?'通信知识 · 不使用频谱帧':'正在询问：'+subject;
    $('target').disabled=sent||speaking||general;
    $('answer-style').disabled=sent||speaking;
    $('submit').hidden=false;
    $('submit').disabled=sent||active||!state.ready||!view;
    $('submit').textContent=analyzing?'分析中…':'开始分析';
    $('send-question').hidden=speaking;
    $('send-question').disabled=sent||active||!q||!state.ready||!enough||[...$('question').value].length>500;
    $('send-question').textContent=sent&&!analyzing?'回答中…':'发送';
    $('phy-follow').setAttribute('aria-pressed',String(!locked));
    $('phy-lock').setAttribute('aria-pressed',String(!!locked));
    $('phy-follow').disabled=sent||talking;
    $('phy-lock').disabled=sent||talking||!view;
    $('phy-relock').hidden=!locked;
    $('phy-relock').disabled=sent||talking||!fresh();
    if($('voice-start').parentNode!==$('inside-voice'))$('inside-voice').append($('voice-start'));
    $('voice-start').classList.toggle('secondary-voice',!!q);
    if(sent){$('voice-start').disabled=true;$('dictate').disabled=true}
    $('thread').classList.add('has-list');
  }
  async function analyze(){
    const view=seen();
    if(!on||sent||!view||$('submit').disabled)return;
    const ctrl=deepCtrl=new AbortController();
    const valid=()=>on&&deepCtrl===ctrl&&locked===view;
    analyzing=sent=true;
    busy(true);
    error(null);
    paint();
    try{
      const data=await lock(view);
      if(!valid()||!data?.snap)return;
      const choice={...data,which:'now',mode:'auto',query:''};
      const cached=window.deepUI.classificationFor(choice.snap);
      const {row,batch}=await window.deepUI.obtain(choice,ctrl,valid);
      if(!valid())return;
      // Newly inferred records are checked by obtain before caching.
      if(cached)verify(row,choice);
      const last={q:'开始分析',answer:row.analysis?.summary||row.answer};
      remember(choice,last,batch);
      manualBatch={...batch,requested_mode:'auto',created_at:new Date().toISOString(),
        results:[{...row,thumbnail:choice.thumb,snapshot:choice.snap.frame}]};
      if(!state.mock){
        state.history.unshift(manualBatch);
        state.history=state.history.slice(0,30);
        persistHistory();
        renderHistory();
      }
    }catch(e){
      if(valid())error(e);
    }finally{
      if(deepCtrl===ctrl){
        deepCtrl=null;
        analyzing=sent=false;
        busy(false);
        window.voiceUI.sync();
      }
    }
  }
  function reset(){
    // The capture poll has its own epoch. A new chat only invalidates turns.
    conversation++;const ctrl=deepCtrl;deepCtrl=null;ctrl?.abort();
    cancelVoice();analyzing=sent=false;pinned=null;older=null;liveTurns=[];draft='';
    snapshots=new WeakMap();
    follow();
    $('target').value='smart';paint();
  }
  async function submit(retry){
    if(!on||sent||(!retry&&$('send-question').disabled))return;
    const start=performance.now();

    const version=epoch,rev=conversation,q=retry?retry.q:$('question').value.trim();
    const ctrl=deepCtrl=new AbortController();
    const valid=()=>version===epoch&&rev===conversation&&ctrl===deepCtrl;
    const selected=choiceKind(q,$('target').value);
    const candidate=retry||window.deepUI.general(q)?null:selected==='prior'?{focus:'prior',prior:pinned}:speech(seen());
    if(candidate&&selected==='prior')busy(true);
    sent=true;paint();error(null);
    let answer;
    try{
      const choice=retry?retry.choice:await resolve(q,candidate);
      if(!valid())return;
      const article=element('article',undefined,'turn'),node=element('div',undefined,'conversation');
      answer=element('p','正在分析…','a');
      node.append(element('strong',q||'这是什么信号？','q'),answer);
      const root=$('voice-turns');
      article.append(element('span',String(root.childElementCount+1).padStart(2,'0'),'num mono'),node);
      stamp(node,choice);root.append(article);paint();root.scrollTop=root.scrollHeight;
      window.deepUI.wait(answer);
      const {text,batch,status}=await window.deepUI.respond({q,choice,node,reply:answer,controller:ctrl,valid,started:start});
      if(!valid())return;
      if(batch&&status==='complete')remember(choice,{q:q||'这是什么信号？',answer:text},batch);
      $('question').value='';$('question').dispatchEvent(new Event('input'));
      root.scrollTop=root.scrollHeight;
    }catch(e){
      if(valid()){if(answer)window.deepUI.show(answer,e.message);else notify(e.message)}
    }finally{
      if(valid()){deepCtrl=null;sent=false;busy(false);window.voiceUI.sync()}
    }
  }
  function input(){
    if(!on)return;
    const typed=!!$('question').value;
    if(typed&&state.mode!=='question'){state.mode='question';renderModes()}
  }
  function expand(){
    const view=visibleView();
    if(!on||!view)return;
    if(viewURL)URL.revokeObjectURL(viewURL);
    viewURL=URL.createObjectURL(view.blob);
    $('enlarged').src=viewURL;$('full-name').textContent=tag(view.frame)+' · 已暂停的查看副本';
    $('full').showModal();
  }
  $('full').addEventListener('close',()=>{if(viewURL){URL.revokeObjectURL(viewURL);viewURL=null}});
  function source(next){
    if(next===on||state.busy)return;
    clearTurnClock();++epoch;window.deepUI.cancel(deepCtrl);deepCtrl=null;
    if(window.voiceUI.active())window.voiceUI.end('数据来源已切换。');
    cancelVoice();analyzing=sent=false;
    clearTimeout(timer);requestAbort?.abort();
    error(null);hideMenu();
    const box=$('question'),log=$('voice-turns');
    if(next){
      offline={mode:state.mode,draft:box.value,turns:[...log.children],hidden:$('voice-log').hidden,
        status:$('voice-status').textContent,silent:$('voice-status').hidden};
      log.replaceChildren(...liveTurns);
      box.value=draft;state.mode=draft?'question':'auto';
      $('voice-status').hidden=true;
    }else{
      draft=box.value;liveTurns=[...log.children];
      for(const p of log.querySelectorAll('.a'))if(p.classList.contains('qa-wait')||p.textContent==='正在分析…')window.deepUI.show(p,'已离开实采，本轮取消。');
      log.replaceChildren(...offline.turns);
      $('voice-log').hidden=offline.hidden;state.mode=offline.mode;box.value=offline.draft;
      $('voice-status').textContent=offline.status;$('voice-status').hidden=offline.silent;
      if(loadedURL)URL.revokeObjectURL(loadedURL);
      loadedURL=null;shown=null;phase='idle';
    }
    on=next;document.body.classList.toggle('is-live',on);
    if(!on){
      discardPhy();
      viewMode='tf';
      document.body.classList.remove('phy-inspect');
      $('phy-panel').hidden=true;
      for(const b of $('phy-tabs').querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',String(b.dataset.mode==='tf'));
    }
    for(const id of ['live-title','live-target','live-session','live-info','rate-label'])$(id).hidden=!on;
    $('source-live').setAttribute('aria-pressed',String(on));
    $('source-file').setAttribute('aria-pressed',String(!on));
    $('live-empty').hidden=!on;
    renderModes();box.dispatchEvent(new Event('input'));
    if(on){clearFrame('loading');poll(epoch)}
    else{displayImage();updateControls()}
  }
  $('source-live').onclick=()=>source(true);
  $('source-file').onclick=()=>source(false);
  $('target').onchange=paint;
  rate.onchange=()=>{
    try{localStorage.setItem(rateKey,rate.value)}catch(_){}
    displayTimes.length=0;
    nextDue=0;
    if(!on||requestAbort)return;
    clearTimeout(timer);
    poll(epoch);
  };
  $('work-views').addEventListener('click',e=>{if(e.target.closest('[data-view]')?.dataset.view!=='upload')source(false)},true);
  addEventListener('hashchange',()=>{if(location.hash!=='#upload')source(false)});
  addEventListener('pagehide',()=>{if(on)source(false)});
  addEventListener('rf-connected',()=>{if(on){clearTimeout(timer);requestAbort?.abort();poll(++epoch)}});
  setInterval(refreshAge,250);
  window.liveUI={analyze,currentBatch:()=>manualBatch,retry:(q,choice)=>submit({q,choice}),busyNow:()=>sent,reset,explain,active,paint,input,submit,canAsk,seen,speech,busy,cancelVoice,resolve,stamp,verify,remember,axis,expand};
})();
