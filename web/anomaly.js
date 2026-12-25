'use strict';
(() => {
 const el=id=>$('a-'+id),root='/api/anomaly/';
 const call=(action,value)=>api(root+action,value===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
 let cat,blind=false,active=false,rev=0,tokenId=null,cur=null,list=[],urls=[],compareVersion=0;
 const number=r=>'Sample '+String(r.number).padStart(3,'0');
 const set=(k,text)=>{el(k).textContent=text};
 const status=(message,done=false)=>{set('status',message);el('status').dataset.done=done?'yes':'no'};
 function options(id,entries,chosen){
  const sel=el(id);sel.replaceChildren(...entries.map(([key,label])=>new Option(label,key)));
  if(entries.some(([key])=>String(key)===String(chosen)))sel.value=chosen;
 }
 function clear(){
  ++rev;tokenId=null;cur=null;compareVersion++;
  urls.forEach(u=>URL.revokeObjectURL(u));urls=[];
  for(const k of ['image','peer'])el(k).removeAttribute('src');
  for(const k of ['result','label','reference','image'])el(k).hidden=true;
  for(const k of ['base','sub','raw','zh','label','position','caption'])set(k,'');
  for(const k of ['run','compare','reveal'])el(k).disabled=true;
  el('result').querySelector('details').open=false;
  set('cost','A3 v2 · RF-GPT');set('compare','对比正常样本');set('run','开始异常检测');
  status('正在载入样本…');
 }
 function describe(r){
  return [number(r),'Bluetooth '+r.mode,cat.kinds[r.kind],cat.faults[r.fault]].filter(Boolean).join(' · ');
 }
 async function picture(peer,n){
  const response=await fetch(root+(peer?'peer':'image')+'?ticket='+encodeURIComponent(tokenId),{headers:{'X-Token':token}});
  if(!response.ok||!response.headers.get('Content-Type')?.startsWith('image/png'))
    throw new RequestError('无法读取该样本的频谱图。',response.status);
  const blob=await response.blob();
  if(n!==rev)return;
  const u=URL.createObjectURL(blob);urls.push(u);
  const img=el(peer?'peer':'image');img.src=u;await img.decode();
  if(n===rev)img.hidden=false;
 }
 async function draw(r){
  clear();const n=rev;cur=r;
  set('caption',blind?'盲测样本 · 标签已隐藏':number(r)+' · Bluetooth '+r.mode);
  set('position',blind?'随机盲测':(list.indexOf(r)+1)+' / '+list.length+' 组');
  try{
   const draw=await call('draw',blind?{blind:true}:{number:r.number});if(n!==rev)return;
   tokenId=draw.ticket;await picture(false,n);if(n!==rev)return;
   el('compare').disabled=blind||r.kind==='normal';el('run').disabled=false;
   status('样本已就绪。开始检测后，可查看 A3 判别和 RF-GPT 中文分析。');
  }catch(e){if(n===rev)status(e.message)}
 }
 function filters(chosen){
  if(!cat||!active)return;
  const mode=el('mode').value,kind=el('kind').value,hw=kind==='rf_frontend_fault';
  el('fault-wrap').hidden=!hw;
  list=cat.samples.filter(r=>(!mode||mode===r.mode)&&(!kind||kind===r.kind)&&(!hw||!el('fault').value||el('fault').value===r.fault));
  options('number',list.map(r=>[r.number,number(r)]),chosen);
  const r=list.find(r=>r.number===Number(el('number').value));
  if(r)draw(r);else{clear();status('没有匹配的样本。')}
 }
 function switchMode(next){
  blind=next;
  for(const k of ['prev','next','filters'])el(k).hidden=blind;
  for(const k of ['blind','browse'])el(k).setAttribute('aria-pressed',String((k==='blind')===blind));
  set('random',blind?'换一组':'随机样本');set('reveal',blind?'揭晓答案':'查看真实标签');
  if(blind)draw(null);else filters();
 }
 async function enter(on){
  active=on;clear();
  if(!on||!state.ready)return;
  const n=rev;
  try{
   const data=await call('catalog');if(n!==rev)return;cat=data;
   options('mode',[['','全部制式'],['BLE','Bluetooth BLE'],['BR/EDR','Bluetooth BR/EDR']]);
   options('kind',[['','全部类别'],...Object.entries(cat.kinds)]);
   options('fault',[['','全部场景'],...Object.entries(cat.faults)]);
   switchMode(blind);
  }catch(e){if(n===rev)status(e.message)}
 }
 for(const k of ['mode','kind','fault'])el(k).onchange=()=>filters();
 el('number').onchange=()=>filters(Number(el('number').value));
 el('blind').onclick=()=>switchMode(true);el('browse').onclick=()=>switchMode(false);
 function move(dir){
  if(blind)return draw(null);if(!list.length)return;
  const i=list.indexOf(cur),next=(i+dir+list.length)%list.length;
  el('number').value=list[next].number;draw(list[next]);
 }
 el('prev').onclick=()=>move(-1);el('next').onclick=()=>move(1);
 el('random').onclick=()=>move(1+Math.floor(Math.random()*Math.max(1,list.length-1)));
 el('compare').onclick=async()=>{
  if(!el('reference').hidden){el('reference').hidden=true;set('compare','对比正常样本');return}
  const n=rev,c=++compareVersion;el('compare').disabled=true;
  try{
   if(!el('peer').hasAttribute('src'))await picture(true,n);
   if(n===rev&&c===compareVersion){el('reference').hidden=false;set('compare','收起对比')}
  }catch(e){if(n===rev)notify(e.message)}
  finally{if(n===rev)el('compare').disabled=false}
 };
 el('run').onclick=async()=>{
  const n=rev;el('run').disabled=true;el('reveal').disabled=true;el('label').hidden=el('result').hidden=true;
  status('正在分析频谱、IQ 波形和接收特征…');set('run','检测中…');set('cost','A3 v2 · RF-GPT');
  try{
   const r=await call('infer',{ticket:tokenId});if(n!==rev)return;
   const b=r.branch,ok=r.state==='ok'&&r.finish==='eos';
   const warning={truncated:'中文输出被截断',invalid:'中文回答格式无效',conflict:'两路结论不一致',incomplete:'中文回答不完整'};
   status(ok?(b.is_anomaly?'异常':'正常'):'需复核 · '+(warning[r.state]||'未完成'),ok);
   set('cost',(r.cached?'缓存 · 原推理 ':'推理 ')+(r.duration_ms/1000).toFixed(2)+' s');
   set('base',b.base_technology==='bluetooth'?'Bluetooth 蓝牙':b.base_technology);
   set('sub',b.is_anomaly?(cat.kinds[b.anomaly_type]||b.anomaly_type_zh):'正常');
   set('zh',ok?JSON.parse(r.raw).summary:'本次结果不完整或有冲突，请查看原答后重试。');
   set('raw',r.raw);el('result').hidden=false;el('reveal').disabled=!ok;
  }catch(e){if(n===rev)status(e.message)}
  finally{if(n===rev){el('run').disabled=false;set('run','再次检测')}}
 };
 el('reveal').onclick=async()=>{
  const n=rev;
  try{
   const r=await call('reveal',{ticket:tokenId});if(n!==rev)return;
   set('label','样本标注 · '+describe(r)+(r.fault?'。具体故障来自仿真标注，A3 仅判别前端故障大类。':''));
   el('label').hidden=false;el('reveal').disabled=true;
   el('compare').disabled=r.kind==='normal';set('caption',number(r)+' · Bluetooth '+r.mode);
  }catch(e){if(n===rev)notify(e.message)}
 };
 function selectView(name){
  const view=name==='anomaly'?'anomaly':'upload';
  for(const button of $('work-views').querySelectorAll('[data-view]')){
   const selected=button.dataset.view===view;
   button.setAttribute('aria-pressed',String(selected));
   $('view-'+button.dataset.view).hidden=!selected;
  }
  if(location.hash!=='#'+view)history.replaceState(null,'',location.pathname+location.search+'#'+view);
  enter(view==='anomaly');
 }
 $('work-views').addEventListener('click',e=>{
  const button=e.target.closest('[data-view]');
  if(button)selectView(button.dataset.view);
 });
 addEventListener('hashchange',()=>selectView(location.hash.slice(1)));
 selectView(location.hash.slice(1));
 addEventListener('rf-connected',()=>{if(active)enter(true)});
})();
