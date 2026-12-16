const byId=id=>document.getElementById(id);
const page=document.body.dataset.page;
const params=new URLSearchParams(location.search);
const content=byId('content'),notice=byId('notice');
const titles={
  overview:['ภาพรวม','ติดตามการรับข้อความ Agent คิวส่ง และความครบของข้อมูล'],
  library:['คลังข้อมูลและไฟล์','ค้นข้อความและสำเนาไฟล์จากห้องที่เลือก'],
  members:['สมาชิกที่พบในประวัติ','รายชื่อผู้ส่งที่ระบบเคยอ่านได้ในห้องนี้'],
  trace:['เส้นทางข้อความ','เหตุการณ์ตั้งแต่รับเข้า ประมวลผล ค้นข้อมูล จนถึงผลส่ง'],
  settings:['ตั้งค่าระบบ','ตัวเชื่อม LINE ผู้ประมวลผล และการเก็บข้อมูล'],
};
byId('title').textContent=titles[page][0];
byId('description').textContent=titles[page][1];
document.title=titles[page][0]+' · LINE CENTER';
const statusLabels={pending:'รอสำรอง',saved:'สำรองแล้ว',unavailable:'ยังเข้าถึงไฟล์ไม่ได้',unsupported:'ต้องแนบสำเนาไฟล์',
  queued:'รอ AI',running:'กำลังทำ',processing:'กำลังประมวลผล',completed:'สำเร็จ',draft:'ได้ร่าง',
  reply_queued:'รอส่ง',sending:'กำลังส่ง',sent:'พบบันทึกใน LINE',failed:'AI ล้มเหลว',
  send_failed:'ส่งไม่สำเร็จ',send_unknown:'ต้องตรวจผลก่อนส่งใหม่',cancelled:'ยกเลิก',retrying:'รอลองใหม่'};
const stages={received:'รับเข้า',stored:'บันทึก', 'group-assistant':'Group Assistant',
  'knowledge-agent':'Knowledge Agent · ค้นข้อมูลในห้อง',answer:'ได้คำตอบ',delivery:'ส่งกลับ LINE'};
const time=value=>value?new Date(value).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'}):'ยังไม่มีข้อมูล';
function node(tag,text,css){
  const element=document.createElement(tag);
  if(text!=null)element.textContent=text;
  if(css)element.className=css;
  return element;
}
function link(label,url){const item=node('a',label);item.href=url;return item;}
function scope(){
  const selected=byId('room').selectedOptions[0];
  return selected?{account:selected.dataset.account,chat:selected.dataset.chat}:null;
}
function query(extra={}){
  return new URLSearchParams({...scope(),...extra});
}
function traceLink(row){
  return link('ดูเส้นทางข้อความ','/trace?'+new URLSearchParams({account:row.accountId,chat:row.chat.id,id:row.id}));
}
async function api(path,options){
  const res=await fetch(path,{signal:AbortSignal.timeout(25_000),...options});
  const data=await res.json();
  if(!res.ok)throw Error(data.error??'อ่านข้อมูลไม่สำเร็จ');
  return data;
}
function note(text){return node('p',text,'center-note');}
function card(title,value,detail){
  const item=node('article',null,'center-card');
  item.append(node('h2',title),node('strong',value),node('p',detail,'center-muted'));
  return item;
}
async function overview(){
  const data=await api('/api/center/overview');
  const grid=node('div',null,'center-grid');
  grid.append(
    card('LINE Watch',data.watch.verified&&data.watch.online?'พร้อมอ่าน':data.watch.online?'รอยืนยันบัญชี':'ออฟไลน์',
      data.watch.error??('เฝ้าดู '+data.watch.roomCount+' ห้อง')),
    card('OpenBot',data.agent.openbot?.state==='ready'?'เชื่อมต่อแล้ว':data.agent.openbotConfigured?'ตั้งค่าแล้ว':'ยังไม่ตั้งค่า',
      'งานล่าสุด '+time(data.agent.lastOpenBot?.updatedAt)),
    card('ข้อความทั้งหมด',data.messages.toLocaleString('th-TH'),'ล่าสุด '+time(data.lastMessageAt)),
    card('งานที่ยังไม่เสร็จ',data.openTasks,'ดูผู้รับผิดชอบและกำหนดส่งในงานและปฏิทิน'),
    card('ไฟล์สำรอง',data.saved+' / '+data.media,'ตัวเลขนี้นับไฟล์ที่บันทึกเนื้อหาแล้ว'),
    card('งานรอ AI',(data.queue.queued??0)+(data.queue.processing??0),'ตรวจร่างและคำตอบจากหน้า Agent'),
    card('การส่ง LINE',data.sender.enabled?(data.sender.online?'ออนไลน์':'รอตัวส่ง'):'ปิดส่งจริง','ส่งยืนยันล่าสุด '+time(data.sender.lastSentAt)),
    card('ต้องตรวจผล',data.queue.send_unknown??0,'ตรวจข้อความใน LINE ก่อนลองส่งอีกครั้ง'),
    card('งานล้มเหลว',(data.queue.failed??0)+(data.queue.send_failed??0),'ดูข้อผิดพลาดและรหัสงานเดิมจากหน้า Agent'),
  );
  content.replaceChildren(grid);
  const actions=node('div',null,'center-actions');
  actions.append(link('เปิด Log','/'),link('ตรวจ Agent','/agent'),link('งานและปฏิทิน','/?view=work'),
    link('ตั้งค่า Agent','/agent/settings'),link('ตรวจการเชื่อมต่อ','/status'),link('ตั้งค่า MCP','/mcp/config'));
  content.append(actions,note('Knowledge Agent ใช้การค้นข้อความและเอกสารในห้องบนเครื่องนี้ แล้วส่งผลให้ Group Assistant ผ่านผู้ประมวลผลที่ตั้งไว้ การแยกเป็น OpenBot สอง Agent และ HippoRAG 2 ยังต้องเชื่อมเพิ่ม'));
}
async function settings(){
  const data=await api('/api/center/overview');
  const grid=node('div',null,'center-grid');
  for(const [title,description,label,url] of [
    ['LINE Desktop MCP',data.watch.verified?'ยืนยันบัญชีแล้ว':'รอยืนยันบัญชีใน LINE','ตั้งพาธ MCP','/mcp/config'],
    ['OpenBot และ Agent',data.agent.openbotConfigured?'ตั้งตัวประมวลผลแล้ว':'ยังไม่มีตัวประมวลผล','ตั้ง Agent รายห้อง','/agent/settings'],
    ['สำรองข้อมูลและไฟล์','รูปที่อ่านได้บันทึกใน SQLite พร้อม checksum ไฟล์อื่นแนบสำเนาจากคลังข้อมูล','ตรวจไฟล์ที่ยังขาด','/library'],
    ['สิทธิ์และ Watch','เปิดรับข้อความและกำหนดโหมดตอบของห้อง','จัดการแชต','/chats'],
  ]){
    const panel=node('article',null,'center-card');
    panel.append(node('h2',title),node('p',description),link(label,url));grid.append(panel);
  }
  const check=node('button','ตรวจการเชื่อมต่อใหม่');
  check.onclick=()=>void refresh();
  content.replaceChildren(grid,check,note('การสำรองและกู้ข้อมูลมีสคริปต์ backup-data.mjs พร้อมตรวจ checksum รายละเอียดอยู่ใน docs/ACCEPTANCE.md ของโปรเจกต์'));
}
function range(){
  const result={};
  for(const key of ['from','to']){
    const value=byId(key).value;
    if(value)result[key]=String(Date.parse(value+':00+07:00'));
  }
  return result;
}
async function library(){
  const q=query({q:byId('search').value,...range()});
  const [events,files]=await Promise.all([api('/api/center/search?'+q),api('/api/center/files?'+q)]);
  content.replaceChildren(note('แสดงสูงสุด 100 รายการต่อประเภท รูปที่เข้าถึงได้สำรองอัตโนมัติขณะบัญชียืนยันแล้ว ไฟล์ชนิดอื่นแนบสำเนาให้ตรงข้อความต้นทางได้ สูงสุด 8 MiB'));
  content.append(node('h2','ไฟล์ · '+files.rows.length+' รายการ'));
  for(const row of files.rows){
    const record=node('article',null,'center-record');
    record.append(node('h3',row.content.fileName??'รูปหรือสื่อจาก LINE'),
      node('p',time(row.time)+' · '+(row.sender.name??'ยังยืนยันชื่อไม่ได้')),
      node('span',statusLabels[row.backup.state]??row.backup.state,'center-tag'));
    const actions=node('div',null,'center-actions');
    actions.append(traceLink(row));
    const fileQuery=new URLSearchParams({account:row.accountId,chat:row.chat.id,id:row.id});
    if(row.backup.state==='saved'){
      actions.append(link('เปิดสำเนา','/api/center/file?'+fileQuery),link('ดาวน์โหลด','/api/center/file?'+fileQuery+'&download=1'));
      if(row.backup.mime?.startsWith('image/')){
        const image=node('img',null,'center-preview');
        image.src='/api/center/file?'+fileQuery;image.alt='สำเนารูปจากข้อความต้นทาง';image.loading='lazy';
        record.append(image);
      }
      record.append(node('p','SHA-256 '+row.backup.checksum,'center-muted'));
    }else{
      if(row.type==='image'){
        const retry=node('button','ลองสำรองรูป');
        retry.onclick=()=>write('/api/center/archive',{...scope(),id:row.id},retry);
        actions.append(retry);
      }
      const upload=node('input');
      upload.type='file';upload.setAttribute('aria-label','แนบสำเนาไฟล์ของข้อความนี้');
      upload.onchange=async()=>{
        const file=upload.files[0];if(!file)return;
        if(file.size>8*1024*1024){notice.textContent='ไฟล์ต้องไม่เกิน 8 MiB';return;}
        if(!confirm('ยืนยันว่าสำเนาไฟล์นี้ตรงกับข้อความต้นทางที่เลือก?'))return;
        const buffer=new Uint8Array(await file.arrayBuffer());
        let binary='';
        for(let i=0;i<buffer.length;i+=32768)binary+=String.fromCharCode(...buffer.subarray(i,i+32768));
        await write('/api/center/upload',{...scope(),id:row.id,base64:btoa(binary)},upload);
      };
      actions.append(upload);
    }
    record.append(actions);content.append(record);
  }
  content.append(node('h2','ข้อความที่พบ · '+events.rows.length+' รายการ'));
  for(const row of events.rows){
    const record=node('article',null,'center-record');
    record.append(node('p',time(row.time)+' · '+(row.sender.name??'ยังยืนยันชื่อไม่ได้')),
      node('pre',row.content.text??row.content.fileName??row.type),traceLink(row));
    content.append(record);
  }
}
async function members(){
  const data=await api('/api/center/members?'+query());
  const q=byId('search').value.trim().toLocaleLowerCase('th');
  const rows=data.rows.filter(row=>!q||[row.name,row.id].some(value=>String(value??'').toLocaleLowerCase('th').includes(q)));
  content.replaceChildren(note('นี่คือผู้ส่งที่พบในประวัติสูงสุด 1,000 คน การยืนยันว่าครบสมาชิกปัจจุบันทุกคนต้องเทียบกับ LINE เพิ่ม รายชื่อที่ตั้งใน Log แสดงที่มาประกอบ'));
  const container=node('div',null,'center-table'),table=node('table');
  const head=node('thead'),headers=node('tr');
  for(const title of ['สมาชิก','ที่มาของชื่อ','ข้อความ','พบล่าสุด'])headers.append(node('th',title));
  head.append(headers);table.append(head);
  const body=node('tbody');
  for(const row of rows){
    const tr=node('tr'),name=node('td',row.name??'ยังยืนยันชื่อไม่ได้');
    name.append(node('small',row.id));
    tr.append(name,node('td',row.own?'บัญชีบอท':({line:'LINE',alias:'ตั้งชื่อใน Log',mention:'แท็กจากหลายผู้ส่ง','history-mention':'แท็กในประวัติ'}[row.nameSource]??'ยังไม่มีหลักฐาน')),
      node('td',row.messages),node('td',time(row.lastSeen)));
    body.append(tr);
  }
  table.append(body);container.append(table);content.append(container,node('p',rows.length+' รายชื่อ'));
}
async function trace(){
  if(!params.get('id'))throw Error('เปิดจากปุ่มดูเส้นทางใน Log หรือคลังข้อมูล');
  const data=await api('/api/center/trace?'+params);
  const event=data.event,job=data.job;
  content.replaceChildren(node('p',event.chat.name+' · '+time(event.time)+' · '+(event.sender.name??'ยังยืนยันชื่อไม่ได้')));
  const origin=node('article',null,'center-record');
  origin.append(node('h2','ข้อความต้นทาง'),node('pre',event.content.text??event.content.fileName??event.type));
  content.append(origin);
  const list=node('ol',null,'center-timeline');
  for(const step of data.steps){
    const li=node('li');
    li.append(node('strong',(stages[step.stage]??step.stage)+' · '+(statusLabels[step.state]??step.state)),node('small',time(step.at)));
    if(step.details.delivery)li.append(node('p',step.details.delivery==='history'?'ข้อมูลย้อนหลัง':'เหตุการณ์จาก Watch'));
    if(step.details.engine)li.append(node('p','ตัวค้น '+step.details.engine));
    if(step.details.provider)li.append(node('p','ผู้ประมวลผล '+step.details.provider));
    if(step.details.approved)li.append(node('p','อนุมัติร่างเข้าคิวส่ง'));
    if(step.details.reviewed)li.append(node('p','บันทึกผลจากการตรวจใน LINE'));
    if(step.details.sources){
      li.append(node('p','พบ '+step.details.sources.length+' แหล่งข้อมูล'));
      for(const source of step.details.sources){
        const sourceLink=source.eventId?link(source.title,'/trace?'+new URLSearchParams({account:event.accountId,chat:event.chat.id,id:source.eventId})):node('p',source.title);
        li.append(sourceLink);
      }
    }
    if(step.details.code)li.append(node('p',step.details.code,'center-error'));
    list.append(li);
  }
  content.append(list);
  if(!data.steps.length)content.append(note('ข้อความนี้เก็บไว้ก่อนเปิดการบันทึกเส้นทาง จึงแสดงได้เฉพาะสถานะงานปัจจุบัน'));
  if(job){
    const answer=node('article',null,'center-record');
    answer.append(node('h2','ผล Agent · '+(statusLabels[job.status]??job.status)),node('pre',job.answer??'ยังไม่มีคำตอบ'));
    if(job.error||job.sendCode)answer.append(node('p',job.sendCode??job.error,'center-error'));
    answer.append(link('จัดการงานเดิม','/agent?'+new URLSearchParams({account:event.accountId,chat:event.chat.id})));
    content.append(answer);
  }else content.append(note('ไม่มีงาน Agent ผูกกับข้อความนี้ ตรวจว่าเป็นประวัติเก่า ข้อความของบอท หรือไม่ตรงโหมดเรียกของห้อง'));
}
async function write(url,data,button){
  button.disabled=true;
  try{
    const result=await api(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
    await refresh();notice.textContent=statusLabels[result.state]??'บันทึกแล้ว';
  }catch(error){notice.textContent=error.message;}
  finally{button.disabled=false;}
}
async function refresh(){
  notice.textContent='กำลังโหลดข้อมูล…';
  try{
    if(!['overview','settings','trace'].includes(page)&&!scope())throw Error('ยังไม่มีห้องในทะเบียน');
    if(scope()){
      const selected=scope();
      params.set('account',selected.account);params.set('chat',selected.chat);
      history.replaceState(null,'','/'+page+'?'+params);
      window.setNavigationRoom?.(selected.account,selected.chat);
    }
    await ({overview,library,members,trace,settings}[page])();
    notice.textContent='';
    byId('updated').textContent='ตรวจล่าสุด '+time(Date.now());
  }catch(error){notice.textContent=error.message;content.replaceChildren();}
}
byId('filters').onsubmit=event=>{event.preventDefault();void refresh();};
async function initialize(){
  if(['library','members'].includes(page)){
    const data=await api('/rooms');
    for(const room of data.rooms){
      const option=new Option(room.name+(room.kind==='group'?' · กลุ่ม':' · ส่วนตัว'),room.account+'/'+room.chatRef);
      option.dataset.account=room.account;option.dataset.chat=room.chatRef;
      byId('room').append(option);
    }
    const key=params.get('account')+'/'+params.get('chat');
    if([...byId('room').options].some(option=>option.value===key))byId('room').value=key;
    byId('filters').hidden=false;
    if(page==='members')for(const id of ['from-label','to-label'])byId(id).hidden=true;
    byId('room').onchange=()=>void refresh();
  }
  await refresh();
}
initialize().catch(error=>{notice.textContent=error.message;});
