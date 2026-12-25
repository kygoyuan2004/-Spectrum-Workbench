'use strict';
(() => {
  const select=$('answer-style');
  const route=()=>select.value;
  const topic=q=>/(?:802\s*[.点]?\s*)?11\s*(?:a[c]?|n|ax|be)\b|11[an](?![a-z])|11ac|Wi[\s-]?Fi|无线局域网|蜂窝|5\s*G|NR|LTE|WLAN|OFDM|MIMO|保护间隔|星座图|EVM|QAM|标称|载波间隔|蓝牙|信噪比|MCS|频谱质心|什么是|解释一下|原理/i.test(q);
  const relative=q=>/这[张幅个段帧次]|本帧|该帧|该信号|这帧|当[前下]|现在|刚刚|刚才|上[一张个帧]|图中|图里|图片|之前|我[的这]|它|实测|你说|这个|那[个张帧]|这里|本次|这是什么|接收[到的]|本图|图上|这[种是]|现在/.test(q);
  const compare=q=>/(?:刚才|刚刚|之前|上一次|上[一张个帧]|前后|两帧|这两张)/.test(q)&&
    /对比|比较|变化|差异|有何差|相差|差多少|各自|分别|区别|不同|一样|哪个|更[宽窄高低]|相比|两帧|比.{0,8}[宽窄高低]/.test(q);
  function selfIntro(q){
    const text=q.replace(/[\s，。！？、,.!?：:]/gu,'');
    return /^(?:你好|您好|嗨)?(?:请问|请你|请您|能不能|能否|可以|请)?(?:你是谁|您是谁|你是哪个助手|你叫什么(?:名字)?|你的名字(?:是|叫)什么|你是什么(?:模型|助手|系统)|你能做什么|你有什么功能|(?:你)?(?:自我介绍(?:一下)?|介绍(?:一下)?(?:你自己|自己|你))|你是(?:RF-?GPT|无线通信工程师)吗)(?:啊|呀|呢|吗|吧|么)?$/i.test(text);
  }
  const definition=q=>/^(?:(?:请问|请|解释一下|介绍一下|科普一下)\s*)*(?:什么是|什么叫|如何区分|怎么区分)|(?:的定义|的原理|是什么意思|有什么区别)/.test(q);
  function countTask(q){
    if(definition(q))return null;
    const quantity=/数量|多少|几[个位台处段次名人]|数一数|数数|计数|统计|估计|用户数|人数|突发数/i.test(q);
    if(quantity&&/蓝牙|Bluetooth|BLE|突发/i.test(q)&&/突发|burst/i.test(q))return 'burst';
    if(quantity&&/用户|终端|人数|几个人|多少人|\bUEs?\b/i.test(q))return 'count_users';
    return null;
  }
  const visual=q=>/形态|形状|图案|纹理|特征|特点|特性|时域|连续|断续|间隙|间歇|能量.*(?:分布|集中|哪里)|亮[带区]|频谱.*(?:外观|分布)|时频.*结构|持续|哪[几两]段|[一二两三四五六七八九\d]段|前一段|后一段|活动段|哪几处|几处|描述.*图|图.*(?:看起来|看出)/.test(q);
  function output(node,label,value){
    if(value==null||value==='')return;
    const d=element('details');d.dataset.output=label;
    d.append(element('summary',label),element('pre',String(value)));node.append(d);
  }
  function deep(q){
    if(!q||state.mock||route()==='quick')return false;
    if(route()==='deep'||selfIntro(q))return true;
    if(/区别|特征|特点|原理|为什么|为何|如何|怎么|对比|比较|解释|说[明说]|介绍|不同|差[异别值]|差多少|相差|有何|关系|依据|证明|支持|一定|必须|可靠|原因|举例|含义|意义|相同|能否|能不能|优缺点|什么叫|什么是|分析一下|具体讲|详细|是不是|前导|协议栈|调制|编码|速率|设备型号|MCS|技术细节|对吗|一样吗|相当于|更[快好]|用途/i.test(q))return true;
    if(topic(q)&&!relative(q)&&!/识别|判断.*信号/.test(q))return true;
    return !(/信号|识别|类型|制式|带宽|频率|采样率|频点|占用|活动|连续|突发|读数|多少|第几帧|波形|参数/.test(q)||window.voiceUI?.pureClass(q));
  }
  // Decide the subject independently of the selected response style.
  function general(q){
    if(!q||state.mock)return false;
    if(selfIntro(q))return true;
    if(!definition(q)&&/信噪比|SNR|EVM|MCS|调制|频偏|速率|带宽|重叠|信号数/i.test(q)&&/多少|几|多大|用的|用了|测得|情况|有没|有无|[？?]$/.test(q)&&!/什么是|是什么|什么区别|原理|一般|通常|定义|如何计算/.test(q))return false;
    if(!definition(q)&&(countTask(q)||visual(q)))return false;
    if(compare(q)||relative(q)||/此刻|此帧|此图|此信号|刚换|重新识别|图像中|这幅|这组|新帧|本轮/.test(q))return false;
    if(/(?:是什么|是什么意思|是啥|有什么区别|有何区别|有何不同|一般在哪|通常在哪)/.test(q)&&topic(q)&&!/信号类型|识别|判断|图中|为什么|判定/.test(q))return true;
    if(/^(请问|请解释|解释一下|介绍一下|介绍|科普一下|请介绍)?\s*(什么是|什么叫|如何区分|怎么区分|为什么不能仅凭|为何不能只)/.test(q))return true;
    if(/识别|判断.*信号|信号特征|上行还是下行|(?:为什么|为何|怎么|如何)(?:会|能|说|认为|认为它|判定|判断|识别|确定|得出|看出|会认为|知道|证明){0,3}(?:是|为|属于)|判断依据|^(请问)?\s*(是|是不是|有没有|有无|没信号|确定是)|有几个用户|多少个?用户|几个人|用了什么|使用了什么|采用了什么/.test(q))return false;
    if(/(?:吗|对吗)[？?。]?$/.test(q)&&!/(区别|原理|支持|能否|一样|可以|标准|通常|一般|如何|为什么|相比)/.test(q)&&topic(q))return false;
    return topic(q)||/定义|概念|有什么用|解释.{0,8}含义|^(请)?(介绍|科普)|什么叫|工作原理/.test(q);
  }
  function stage(name){
    window.dispatchEvent(new CustomEvent('rf-dialog-stage',{detail:{event:name,at:performance.now()}}));
  }
  function wait(el,label='思考中'){
    el.classList.add('qa-wait');el.setAttribute('aria-busy','true');el.textContent=label;
  }
  function show(el,value){
    el.classList.remove('qa-wait');el.removeAttribute('aria-busy');el.textContent=value;
    const view=$('voice-turns');view.scrollTop=view.scrollHeight;
  }
  function cancel(ctrl){
    if(!ctrl)return;
    ctrl.abort();
    const el=ctrl.reply;
    if(el&&el.isConnected)show(el,el.classList.contains('qa-wait')?'已取消':el.textContent+'（已中断）');
  }
  async function stream(opts){
    const {q,id,prior,reply,node,controller,valid,push,fallback}=opts;
    const started=performance.now();
    controller.reply=reply;
    const timer=setTimeout(()=>controller.abort(),95000);
    const tag=element('span','深度问答 · 正在连接','sub qa-source');node.append(tag);
    let text='',buf='',speech='',done=false,kind='deep',saw=false;
    wait(reply);stage('request');
    function part(v,final=false){
      if(!valid())throw new DOMException('已取消','AbortError');
      if(v){
        if(!text&&!v.trim())return;
        if(!saw){saw=true;stage('firstText')}
        text+=v;speech+=v;
        show(reply,text);
      }
      if(!push)return;
      while(speech){
        // Keep short lead-ins with their sentence, and do not synthesize bare punctuation.
        let n=0;
        for(const stop of speech.matchAll(/[。！？!?\n]+/gu)){
          const end=stop.index+stop[0].length;
          if(end>=9||final){n=end;break}
        }
        if(!n&&speech.length>=30){
          const comma=Math.max(speech.lastIndexOf('，',42),speech.lastIndexOf('；',42));
          if(comma>=15)n=comma+1;
        }
        if(!n&&!final)break;
        const value=speech.slice(0,n||speech.length).trim();
        speech=speech.slice(n||speech.length);
        if(/[\p{L}\p{N}]/u.test(value))push(value);
      }
    }
    try{
      const r=await fetch('/api/knowledge/dialog',{method:'POST',signal:controller.signal,
        headers:{'Content-Type':'application/json','X-Token':token},
        body:JSON.stringify({question:q,id,prior,visual:opts.visual,memory:opts.memory})});
      if(r.status===401){$('access').hidden=false;state.ready=false}
      if(!r.ok){
        const detail=(await r.json().catch(()=>null))?.detail;
        throw Object.assign(new Error(detail||'问答请求失败'),{status:r.status});
      }
      const reader=r.body.getReader(),dec=new TextDecoder();
      while(!done){
        const next=await reader.read();
        if(!valid())throw new DOMException('取消','AbortError');
        if(next.done)break;
        buf+=dec.decode(next.value,{stream:true});
        if(buf.length>65536)throw Error('问答数据异常');
        let i;
        while((i=buf.indexOf('\n'))>=0){
          const m=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);
          if(m.kind==='start'){
            kind=m.path;
            tag.textContent=kind==='guard'?'同帧证据校验':'深度思考';
          }else if(m.kind==='observations'){
            output(node,'看图描述（3B 原文）',m.raw);
            output(node,m.measured?'同帧测量说明':'图上可核对的观察',m.notes?.join('\n'));
            if(m.memory)node.dataset.memory=m.memory;
          }else if(m.kind==='grounded'){
            tag.textContent='按可核对的观察回答';
          }else if(m.kind==='part'){
            // The server emits complete sentences for image-grounded requests.
            if(opts.conflict?.(m.text)){
              part((text?'\n':'')+fallback,true);
              kind='facts';tag.textContent='按同帧识别结果回答';
              done=true;await reader.cancel().catch(()=>{});break;
            }
            part(m.text);
          }
          else if(m.kind==='end')done=true;
          else if(m.kind==='failed')throw Error('生成中断');
        }
      }
      if(!done||!text.trim())throw Error('未收到完整回答');
      part('',true);
    }catch(e){
      if(!valid())throw e;
      kind='fallback';node.dataset.status=id&&!saw?'classified_only':'interrupted';
      const why=({401:'登录已过期，请重新登录。',429:'深度问答正在排队，请稍后重试。',503:'深度问答连接暂时中断，请稍后重试。',409:e.message,400:e.message})[e.status];
      tag.textContent=({401:'需要登录',429:'服务繁忙',503:'深度问答离线',409:'请重新选择图片',400:'请检查问题'})[e.status]||'深度问答未完成';
      if(!text){
        const brief=(why||'深度问答未返回结果，请稍后重试。')+(fallback?'\n以下为快速识别结果。\n'+fallback:'');
        part(brief,true);
      }else{
        speech='';part('\n回答中断，请重新提问。',true);
      }
    }finally{clearTimeout(timer);controller.reply=null}
    node.dataset.ms=String(Math.round(performance.now()-started));
    node.dataset.path=kind;stage('textEnd');
    return text.trim();
  }
  // Keys are either one uploaded File entry or one verified snapshot object.
  // Text and speech use the same record. History and TX settings are never inputs.
  const facts=new WeakMap();
  let offlineCtrl;
  const memories=new WeakMap();
  function seed(key,upload,batch,row=batch.results[0]){
    if(row?.ok&&row.mode==='auto'&&row.id===upload.id&&row.answer?.trim())
      facts.set(key,{upload,batch,row});
  }
  function check(valid){
    if(!valid())throw new DOMException('已取消','AbortError');
  }
  async function obtain(choice,controller,valid){
    const key=choice.snap||choice.entry;
    if(!key)throw Error('请先选择图片，或直接询问通信知识。');
    if(facts.has(key))return facts.get(key);
    const signal=controller.signal;
    let upload=choice.snap;
    if(!upload){
      const file=choice.entry.file;
      const info=await api('/api/upload',{method:'POST',signal,body:file,
        headers:{'Content-Type':'application/octet-stream','X-Filename':encodeURIComponent(file.name)}});
      upload={...info,thumbnail:await thumbnail(file)};
      check(valid);
    }
    const batch=await api('/api/infer',{method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ids:[upload.id],mode:'auto',...modelRequest('auto'),voice:true})});
    check(valid);
    if(!choice.snap)checkResults(batch,[upload],'auto');
    const row=batch.results?.[0];
    if(!row?.ok||row.id!==upload.id||row.mode!=='auto'||!row.answer?.trim())throw Error('未收到有效分类结果。');
    if(choice.snap)window.liveUI.verify(row,choice);
    seed(key,upload,batch);
    return facts.get(key);
  }
  const users=q=>/用户|几个人|人数|多少人|几台|几个终端|\bUEs?\b/i.test(q);
  function describe(record,choice,q){
    const {row}=record,code=row.answer.trim().toLowerCase();
    const name=signals[code]?.[0]||row.answer;
    const out=choice.snap?[window.liveUI.explain(row,{...choice,query:q})]:['图像分类结果为 '+name+'。'];
    if(!choice.snap){
      if(/有没有|有无|没[有收得到]*信号|有信号|存在信号/.test(q))out.push('仅凭这张图片无法独立确认接收端是否有有效信号。');
      if(/调制|编码|速率|上行|下行|QAM|QPSK|MCS/i.test(q))out.push('仅凭这张图无法确认调制、编码或信道参数。');
      if(/带宽|采样率|频率|频点|活动占比|多少赫兹/.test(q))out.push('这张图没有配套的接收测量记录，无法确认具体数值。');
      if(code==='wlan'&&/11[an]|子制式|具体制式|哪种制式/i.test(q))out.push('缺少同帧协议校验，无法确认具体 WLAN 制式。');
    }
    if(choice.which==='prior')out[0]=out[0].replace('当前信号','锁定帧中的信号');
    if(users(q))out.push('当前记录缺少用户数量的可靠证据，无法确定有几位用户。');
    return out.join('\n');
  }
  function contradicts(sentence,record){
    const text=sentence.replace(/\s+/g,'');
    const claim=/(?:^|本帧|当前|图中|这张图|识别结果|分类结果|该帧|此帧|信号|波形|图像)(?:可判定|识别|判断|分类|确定|应|可能|确实|主要|更像|属于|是|为|显示|符合|指向|结果|[:：，])+(?:一个|典型的|标准的)?(5G(?:NR)?|NR|WLAN|Wi-?Fi|蓝牙|Bluetooth|LTE|UMTS|DVB-S2|IEEE802\.11)/i.exec(text);
    if(!claim)return false;
    const label=claim[1].toLowerCase().replace(/^5g.*$/,'nr').replace(/^(?:wi-?fi|ieee.*)$/,'wlan').replace('蓝牙','bluetooth').replace('dvb-s2','dvbs2');
    return label!==record.row.answer.trim().toLowerCase();
  }
  async function answer(opts){
    const {choice,q,node,reply,controller,valid,push}=opts;
    node.dataset.mode='question';
    node.dataset.status='complete';node.dataset.subject=choice.general?'knowledge':'image';
    if(choice.general){
      if(!choice.live)node.prepend(element('div','通信知识 · 不使用频谱图','live-stamp'));
      return {text:await stream(opts)};
    }
    const alreadyVerified=choice.snap&&facts.has(choice.snap);
    const record=await obtain(choice,controller,valid);check(valid);
    const {row,batch,upload}=record;
    if(!choice.snap)showClassification(row);
    else if(alreadyVerified)window.liveUI.verify(row,choice);
    output(node,'分类输出',row.answer);
    const key=choice.entry||choice.snap;
    const report=row.analysis;
    const needsReport=/特征|特点|特性|整体情况|所有参数|分析.{0,6}(?:频谱|信号)|介绍.{0,6}(?:频谱|信号)/.test(q);
    const task=countTask(q);
    const sameField=label=>report?.rows.find(v=>v.label===label);
    const explainMore=/原理|为什么|怎么|如何|区别|影响|原因|含义|解释/.test(q);
    if(report&&!choice.compareWith){
      let text='';
      if(report.weak||report.conflict||needsReport)text=report.summary;
      else if(!explainMore){
        const fields=[
          [/信噪比|SNR/i,'训练序列 SNR','当前记录缺少可信噪声参考，无法给出信噪比。'],
          [/几.{0,1}信号|多少.{0,2}信号|信号数量/,'信号数量'],
          [/重叠|交叠|重合/,'信号重叠'],
          [/连续|间隔|间隙|是否持续|活动占比|时间占用|持续还是突发/,'时间占用'],
          [/占用频段|频率范围/,'频率范围','缺少有刻度的接收数据，无法给出频率范围。'],
          [/频偏/,'载波频偏','当前记录缺少有效的载波频偏估计。'],
          [/实际速率|实际吞吐/,'实际吞吐量','当前没有实测吞吐量。'],
          [/速率/,'标称物理层速率','当前记录没有通过验证的速率。'],
          [/EVM/i,'RMS EVM','暂未取得可校验的均衡符号，无法给出 EVM。'],
          [/调制|QAM|PSK/i,'调制方式'],
          [/MCS/i,'MCS','本次解调没有提供 MCS。'],
          [/空间流/,'空间流数','未确认空间流数。'],
          [/星座图/,'解调校验','当前没有通过校验的星座点。']
        ];
        if(task==='count_users'&&(report.code!=='wlan'||sameField('用户数量')?.source||choice.snap)){
          fields.unshift([/./,'用户数量']);
        }
        if(task==='burst'&&sameField('蓝牙突发'))fields.unshift([/./,'蓝牙突发']);
        for(const [pattern,label,fallback] of fields){
          if(!pattern.test(q))continue;
          const item=sameField(label);
          text=item?(item.source?item.label+'为 '+item.value+(item.source==='模型估计'?'（模型估计）':'')+'。':item.label+'方面，'+item.value+'。'):fallback;
          break;
        }
      }
      if(text){
        node.dataset.path='facts';show(reply,text);if(push)push(text);stage('textEnd');
        return {text,batch,row,upload};
      }
    }
    if(task&&!choice.compareWith&&((task==='burst'&&report?.code==='bluetooth')||(task==='count_users'&&report?.code==='wlan'))){
      if(choice.snap?.frame.quality==='insufficient'){
        const text='本帧信号不足，无法可靠计数。';show(reply,text);if(push)push(text);return {text,batch,row,upload};
      }
      const result=await api('/api/infer',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ids:[upload.id],mode:task})});
      check(valid);checkResults(result,[upload],task);
      const counted=result.results[0];
      if(!counted.ok)throw Error('专项计数未完成。');
      if(choice.snap)window.liveUI.verify(counted,choice);
      if(counted.analysis){
        row.analysis=counted.analysis;
        if(!choice.snap)showClassification(row);
      }
      const text=task==='burst'?'蓝牙专项估计检测到 '+counted.count+' 个突发。':'用户数专项估计为 '+counted.answer.replace(/(\d)-(\d)/g,'$1–$2')+' 个用户（区间估计）。';
      output(node,'专项输出',counted.count??counted.answer);node.dataset.path=task;show(reply,text);
      if(push)push(text);stage('textEnd');memories.delete(key);return {text,batch,row,upload};
    }
    let base=describe(record,choice,q);
    const old=choice.compareWith;
    if(old){
      const previous=facts.get(old.snap);
      if(!previous)throw Error('缺少上一帧的识别记录，请先识别后再比较。');
      const a=choice.snap.frame,b=old.snap.frame;
      base='当前第 '+a.sequence+' 帧\n'+base+'\n上次第 '+b.sequence+' 帧\n'+describe(previous,old,q).replace('当前信号','上次信号');
      const delta=a.measure.bandwidth_hz-b.measure.bandwidth_hz;
      if(a.measure.bandwidth_hz>0&&b.measure.bandwidth_hz>0)
        base+='\n两帧占用带宽'+(delta===0?'相同。':(delta>0?'增加':'减少')+Number((Math.abs(delta)/1e6).toFixed(6))+' MHz。');
    }
    const direct=users(q)||/这张图是什么|这是什么图|这是什么协议|是(?:不是)?\s*(?:5\s*G|NR|WLAN|LTE|Wi-?Fi)\s*吗/i.test(q)||/调制|编码|有没有信号|有无信号|没信号|使用.{0,3}QAM|几个终端|具体制式/i.test(q)||
      (window.voiceUI.pureClass(q)&&!/为什么|解释|特征|原理|如何|区别|依据|详细|说明/.test(q));
    let text;
    if(visual(q)&&!old&&!definition(q)){
      text=await stream({...opts,id:row.id,visual:route()==='quick'?'quick':'deep',memory:memories.get(key),fallback:'',conflict:undefined});
    }else if(!old && /带宽|中心频率|采样率|频点|活动占比/.test(q)&&!/为什么|为何|依据|原理|比较|区别|如何/.test(q)){
      const m=choice.snap?.frame?.measure,f=choice.snap?.frame;
      if(/带宽/.test(q))text=f?.quality==='ok'&&m?.bandwidth_hz>0?'同帧 IQ 估计的占用带宽约为 '+Number((m.bandwidth_hz/1e6).toFixed(4))+' MHz。':'没有可核验的同帧带宽测量，无法给出 MHz 数值。';
      else if(/采样率/.test(q))text=f?.fs_hz?'接收采样率为 '+f.fs_hz/1e6+' MS/s。':'这张图没有接收采样率记录。';
      else if(/中心频率|频点/.test(q))text=f?.center_hz?'接收中心频率为 '+f.center_hz/1e6+' MHz。':'这张图没有接收中心频率记录。';
      else text=f?.quality==='ok'&&Number.isFinite(m?.active_fraction)?'同帧接收活动占比约 '+(m.active_fraction*100).toFixed(1)+'%。':'缺少同帧接收活动测量。';
      output(node,'测量说明',text);show(reply,text);if(push)push(text);stage('textEnd');
    }else if(deep(q) && (old ? route()==='deep'||/为什么|解释|原因|详细/.test(q) : !direct||route()==='deep')){
      text=await stream({...opts,id:row.id,prior:old?.snap.id,memory:memories.get(key),fallback:base,conflict:old?undefined:s=>contradicts(s,record)});
    }else{
      text=base;node.dataset.path=old?'compare':'facts';show(reply,text);
      if(push)push(text);
      stage('textEnd');
    }
    check(valid);
    if(node.dataset.status==='complete'){
      if(node.dataset.memory)memories.set(key,node.dataset.memory);else memories.delete(key);
    }
    return {text,batch,row,upload};
  }
  function snapshotOutputs(node){
    return Object.fromEntries([...node.querySelectorAll('[data-output]')].map(d=>[d.dataset.output,d.querySelector('pre').textContent]));
  }
  const names={complete:'回答完成',classified_only:'仅有分类结果',interrupted:'回答中断'};
  async function respond(opts){
    const {choice,q,node,reply,valid}=opts;
    const start=opts.started??performance.now(),stop=turnClock(start);
    const ownJob=!!(choice.live||choice.snap||window.voiceUI?.talking());
    if(ownJob){state.job='queued';renderJob()}
    let result={};
    try{
      result=await answer(opts);check(valid);
    }catch(e){
      if(!valid()){stop();throw e}
      node.dataset.status=node.querySelector('[data-output="分类输出"]')?'classified_only':'interrupted';
      show(reply,e.message||'本轮回答中断。');
    }
    if(!valid()){stop();throw new DOMException('已取消','AbortError')}
    const ms=stop(),status=node.dataset.status||'complete';
    const text=reply.textContent;
    node.dataset.ms=String(ms);
    node.dataset.status=status;
    if(ownJob){state.job=status==='complete'?'done':status;renderJob()}
    $('turn-clock').textContent=names[status]+' · 本轮 '+elapsed(ms);
    const foot=element('div',names[status]+' · 本轮 '+elapsed(ms),'sub');node.append(foot);
    if(status!=='complete'){
      const retry=element('button',choice.snap?'用原锁定帧重试':choice.entry?'用同一张图重试':'重试本轮','quiet');
      retry.onclick=()=>{
        if(state.busy||window.voiceUI.active()||window.liveUI?.busyNow())return;
        if(choice.live||choice.snap){if(window.liveUI.active())window.liveUI.retry(q,choice)}
        else if(!window.liveUI.active()&&(!choice.entry||state.files.includes(choice.entry))){
          if(choice.entry&&choice.entry!==selectedEntry)selectImage(choice.entry);
          offline(q,choice.entry);
        }
      };node.append(retry);
    }
    const record=choice.general?null:facts.get(choice.entry||choice.snap),image=record?.upload;
    const name=image?.name||choice.entry?.file.name||(choice.snap?'capture.png':'通信知识');
    const item={id:image?.id,name,image:name,mode:'question',index:1,question:q||'这是什么信号？',answer:text,
      status,ok:status==='complete',dur_ms:ms,outputs:snapshotOutputs(node),warnings:[],cached:false,
      thumbnail:image?.thumbnail||choice.thumb||'',snapshot:choice.snap?.frame,deep_path:node.dataset.path};
    const saved={results:[item],requested_mode:'question',created_at:new Date().toISOString(),input_count:1,req_id:'qa_'+crypto.getRandomValues(new Uint32Array(3)).join('-'),dur_ms:ms,backend:'real',state:status};
    state.history.unshift(saved);state.history=state.history.slice(0,30);persistHistory();renderHistory();
    return {...result,text,status};
  }
  async function offline(q,entry){
    const now=performance.now(),root=$('voice-turns');
    const controller=offlineCtrl=new AbortController(),valid=()=>offlineCtrl===controller;
    error(null);state.busy=true;setJob('queued');
    const art=element('article',undefined,'turn'),node=element('div',undefined,'conversation'),reply=element('p',undefined,'a');
    node.append(element('strong',q,'q'),reply);
    art.append(element('span',String(root.childElementCount+1).padStart(2,'0'),'num mono'),node);root.append(art);
    $('voice-log').hidden=false;wait(reply);updateControls();root.scrollTop=root.scrollHeight;
    try{
      const {status}=await respond({choice:{entry,general:general(q)},q,reply,node,controller,valid,started:now});
      check(valid);
      setJob(status==='complete'?'done':status);$('question').value='';$('question').dispatchEvent(new Event('input'));
    }catch(e){
      if(valid()){show(reply,e.message);setJob('failed');error(e)}
    }finally{if(valid()){offlineCtrl=null;state.busy=false;updateControls()}}
  }
  let imageThreads=new WeakMap();
  function fileChanged(next){
    if(window.liveUI?.active())return;
    const root=$('voice-turns');
    if(selectedEntry)imageThreads.set(selectedEntry,[...root.children]);
    const saved=next?imageThreads.get(next):[];
    root.replaceChildren(...(saved||[]));$('voice-log').hidden=!root.childElementCount;
    $('voice-status').hidden=true;
  }
  function leaveTask(){
    if(!offlineCtrl)return;
    const ctrl=offlineCtrl;offlineCtrl=null;
    const node=$('voice-turns').lastElementChild?.querySelector('.conversation');
    if(node){node.dataset.status='interrupted';show(node.querySelector('.a'),'已切换任务，本轮回答已中断。')}
    ctrl.abort();
  }
  function reset(){
    const live=window.liveUI?.active();
    if(!live && state.busy && !offlineCtrl)return;
    window.voiceUI.end('');
    if(live)window.liveUI.reset();
    else {
      if(offlineCtrl){
        const ctrl=offlineCtrl;offlineCtrl=null;ctrl.abort();
        state.busy=false;state.job='idle';renderJob();
      }
      imageThreads=new WeakMap();for(const entry of state.files){memories.delete(entry)}
      classification=null;$('inline-results').replaceChildren();
    }
    state.job='idle';renderJob();clearTurnClock();$('voice-turns').replaceChildren();$('voice-status').textContent='';$('voice-status').hidden=true;
    $('voice-log').hidden=!live;$('question').value='';error(null);
    $('question').dispatchEvent(new Event('input'));updateControls();notify('已开始新对话');
  }
  $('new-chat').onclick=reset;
  select.onchange=()=>{updateControls();window.liveUI?.paint()};
  window.deepUI={obtain,classificationFor:key=>facts.get(key)?.row,leaveTask,snapshotOutputs,names,deep,general,compare,stage,route,wait,show,stream,cancel,offline,respond,seed,fileChanged,pending:()=>!!offlineCtrl};
})();
