const getEl = id => document.getElementById(id);
const rooms = new Map();
const dateKeys = new Set(['from','to','dueAt','start','end']);
const displayTime = value => new Date(value).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',hour12:false});
const priority = { urgent:'ด่วน', task:'งาน', question:'คำถาม', notice:'ข้อมูล' };
const taskStatus = { open:'เปิด', waiting:'รอ', done:'เสร็จ' };
let state;
let generation=0;
let busy=false;
let editingTask=null;
let publicItem;

function selected() { return rooms.get(getEl('room').value); }
function element(tag,value='') { return Object.assign(document.createElement(tag),{textContent:value}); }

async function json(url,config) {
  const response=await fetch(url,config);
  const data=await response.json();
  if (!response.ok) throw Error(data.error || 'ทำรายการไม่สำเร็จ');
  return data;
}

function change(action,values={}) {
  const room=selected();
  if (!room) throw Error('เลือกห้องก่อน');
  return json('/api/secretary',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({account:room.account,chat:room.chatRef,action,...values})});
}

function display(id,value) { getEl(id).textContent=value; }
function list(id,rows,render,empty='ยังไม่มีรายการ') {
  getEl(id).replaceChildren(...(rows.length?rows.map(render):[element('li',empty)]));
}

function addAction(parent,label,action,values,confirmText) {
  const button=element('button',label);
  button.type='button';
  button.addEventListener('click',()=> {
    if (confirmText && !confirm(confirmText)) return;
    void perform(()=>change(action,values));
  });
  parent.append(button);
}

function setOptions(id,rows,describe,value,empty='เลือก') {
  const field=getEl(id);
  const previous=field.value;
  field.replaceChildren(new Option(empty,''),...rows.map(row=>new Option(describe(row),value(row))));
  if ([...field.options].some(option=>option.value===previous)) field.value=previous;
}

function render(data) {
  state=data;
  display('counts',[
    'รอตอบ '+data.inbox.awaiting.length,'งานค้าง '+data.tasks.filter(task=>task.status!=='done').length,
    'ถึงเวลาเตือน '+data.reminders.filter(item=>item.due).length,'เรื่องที่ต้องตรวจ '+data.escalations.filter(row=>row.state==='open').length,
  ].join(' · '));
  const renderInbox=row=>{
    const li=element('li',(priority[row.priority]||'ข้อมูล')+' · '+displayTime(row.time)+' · '+(row.sender?row.sender+' · ':'')+(row.text||row.type));
    if (!row.handled) addAction(li,'จัดการแล้ว','mark-handled',{eventId:row.eventId});
    return li;
  };
  list('awaiting',data.inbox.awaiting,renderInbox,'ไม่มีเรื่องรอตอบ');
  list('triage',data.inbox.entries.slice(0,35),renderInbox,'ไม่มีข้อความที่ต้องคัดใหม่');
  const publicLabels=new Map(data.publicLabels.map(row=>[row.id,row]));
  const meetingLabels=new Map(data.publicMeetingLabels.map(row=>[row.id,row]));
  function publicationActions(li,kind,id,published){
    if(published) {
      li.append(element('small',(data.publicBoard?.enabled?'แสดงใน CEO FLOW · ':'รอเปิดหน้าเช็กงาน · ')+published.title));
      addAction(li,'ซ่อนจาก CEO FLOW','unpublish-'+kind,{id});
    }
    const publish=element('button',published?'แก้ชื่อที่เผยแพร่':'เลือกเผยแพร่ใน CEO FLOW');
    publish.type='button';
    publish.onclick=()=>{
      publicItem={kind,id};
      const form=getEl('publish-task-form');
      for(const key of ['title','assigner','assignee']) form.elements[key].value=published?.[key]??'';
      getEl('publish-task-people').hidden=kind==='meeting';
      display('publish-task-heading',kind==='meeting'?'เผยแพร่นัดหมายใน CEO FLOW':'เผยแพร่งานใน CEO FLOW');
      display('publish-task-feedback','');
      getEl('publish-task-dialog').showModal();
    };
    li.append(publish);
  }
  list('tasks',data.tasks,task=>{
    const note=[task.title,taskStatus[task.status],'ผู้มอบหมาย '+(task.assigner||'ยังไม่ทราบ'),
      'ผู้รับผิดชอบ '+(task.owner||'ยังไม่ระบุ'),task.dueAt?displayTime(task.dueAt):null].filter(Boolean).join(' · ');
    const li=element('li',note);
    const edit=element('button','แก้ไขงาน');
    edit.type='button'; edit.onclick=()=>beginTaskEdit(task); li.append(edit);
    if(task.status!=='waiting'&&task.status!=='done')addAction(li,'รอข้อมูล','update-task',{id:task.id,status:'waiting'});
    addAction(li,task.status==='done'?'เปิดอีกครั้ง':'เสร็จแล้ว','update-task',{id:task.id,status:task.status==='done'?'open':'done'});
    publicationActions(li,'task',task.id,publicLabels.get(task.id));
    return li;
  });
  setOptions('reminder-task',data.tasks.filter(task=>task.status!=='done'),task=>task.title,task=>task.id,'ไม่ผูกกับงาน');
  list('reminders',data.reminders,row=>{
    const li=element('li',(row.due?'ถึงเวลา · ':'')+row.text+' · '+displayTime(row.dueAt)+(row.state==='done'?' · รับทราบแล้ว':''));
    if(row.report)li.append(element('pre','สรุปวันนั้น · ข้อความ '+row.report.total+
      ' · งานค้าง '+row.report.taskCounts.open+' · งานเสร็จ '+row.report.taskCounts.done+
      (row.report.decisions.length?'\n'+row.report.decisions.map(item=>item.text).join('\n'):'')));
    if(row.due)addAction(li,'รับทราบ','ack-reminder',{id:row.id,expectedDueAt:row.dueAt});
    return li;
  });
  list('meetings',data.meetings,row=>{
    const li=element('li',row.title+' · '+displayTime(row.start)+'–'+displayTime(row.end)+' · '+row.state);
    if(row.state==='draft'&&row.attendees&&data.policy.connectorWrite)addAction(li,'เสนอส่งคำเชิญ','propose-write',
      {name:'calendar.invite',input:{meetingId:row.id}});
    publicationActions(li,'meeting',row.id,meetingLabels.get(row.id));
    return li;
  });
  list('facts',data.facts,row=>{
    const li=element('li',row.key+' = '+row.value);
    addAction(li,'ลืมข้อมูล','forget',{id:row.id},'ลบความจำรายการนี้ของห้องใช่ไหม?');
    return li;
  });
  list('attachments',data.attachments,row=>element('li',row.mime+' · '+row.text.slice(0,400)));
  list('requests',data.requests,row=>{
    const li=element('li',row.name+' · '+row.args.title+' · '+row.status+(row.reference?' · '+row.reference:''));
    if(row.status==='pending'&&data.connectors.writes&&data.policy.connectorWrite)addAction(li,'อนุมัติบันทึก','approve-write',
      {id:row.id,expectedStatus:'pending'},'ยืนยันให้ส่งรายการนี้ไปบันทึกในระบบภายนอกใช่ไหม?');
    return li;
  });
  list('escalations',data.escalations,row=>{
    const li=element('li',row.reason+(row.resolution?' · '+row.resolution:''));
    if(row.state==='open'){
      const button=element('button','บันทึกผลตรวจ');button.type='button';
      button.onclick=()=>{const resolution=prompt('ผลตรวจ');if(resolution?.trim())void perform(()=>change('resolve-escalation',{id:row.id,resolution}));};
      li.append(button);
    }
    return li;
  });
  list('outbound',data.outboundIssues,row=>element('li',displayTime(row.updatedAt)+' · '+row.status+(row.error?' · '+row.error:'')));
  list('audit',data.audit,row=>element('li',displayTime(row.time)+' · '+row.action+' · '+row.result));
  display('connector-status',(data.connectors.tools?'มีตัวเชื่อม Calendar / CRM':'ยังไม่มีตัวเชื่อม Calendar / CRM')+
    ' · '+(data.connectors.media?'มีตัวอ่านสื่อ':'ยังไม่มีตัวอ่านสื่อภายนอก')+
    ' · Agent: '+data.agentPolicy.mode);
}

async function refresh(loadEvents=false){
  const room=selected();
  if(!room)return;
  const token=++generation;
  const query=new URLSearchParams({account:room.account,chat:room.chatRef});
  window.setNavigationRoom(room.account,room.chatRef);
  const [data,latest]=await Promise.all([json('/api/secretary?'+query),loadEvents?json('/events?'+query):null]);
  if(token!==generation)return;
  if(latest){
    const rows=latest.events.filter(row=>row.origin==='line-desktop-mcp'&&row.id);
    const describe=row=>displayTime(row.time)+' · '+(row.content.text||row.content.fileName||row.type).slice(0,90);
    setOptions('task-event',rows,describe,row=>row.id,'ไม่ผูกข้อความ');
    setOptions('draft-event',rows.filter(row=>row.type==='text'&&!row.sender.own),describe,row=>row.id,'เลือกข้อความ');
    setOptions('media-event',rows.filter(row=>['image','audio','file','video','sticker'].includes(row.type)),describe,row=>row.id,'เลือกสื่อ');
    getEl('agent-link').href='/agent?'+query;
    getEl('import-link').href='/agent/settings?'+query+'#knowledge';
  }
  render(data);
}

getEl('publish-task-cancel').onclick=()=>getEl('publish-task-dialog').close();
getEl('publish-task-form').onsubmit=async event=>{
  event.preventDefault();
  if(busy) return;
  const button=getEl('publish-task-save');
  const {title,assigner,assignee}=Object.fromEntries(new FormData(event.currentTarget));
  button.disabled=true;
  display('publish-task-feedback','กำลังบันทึก…');
  await perform(()=>change('publish-'+publicItem.kind,{id:publicItem.id,title,assigner,assignee}),()=>getEl('publish-task-dialog').close(),
    error=>display('publish-task-feedback',error.message));
  button.disabled=false;
};

async function perform(operation,show,onError){
  if(busy)return;
  busy=true;getEl('room').disabled=true;display('notice','กำลังดำเนินการ');
  try {
    const result=await operation();
    display('notice','ดำเนินการแล้ว');
    show?.(result);
    await refresh();
  }catch(error){display('notice',error.message);onError?.(error);await refresh().catch(()=>{});}
  finally{busy=false;getEl('room').disabled=false;}
}

function fields(form){
  const data={};
  for(const entry of form.elements){
    if(!entry.name||entry.type==='file')continue;
    const value=entry.value.trim();
    if(entry.type==='checkbox')data[entry.name]=entry.checked;
    else if(value)data[entry.name]=dateKeys.has(entry.name)?new Date(value).toISOString():value;
  }
  return data;
}

function beginTaskEdit(task){
  editingTask=task;
  const form=getEl('task-form');
  form.elements.title.value=task.title;
  form.elements.assigner.value=task.assigner??'';
  form.elements.owner.value=task.owner??'';
  const due=task.dueAt?new Date(task.dueAt):null;
  form.elements.dueAt.value=due?new Date(task.dueAt-due.getTimezoneOffset()*60000).toISOString().slice(0,16):'';
  form.elements.eventId.value=task.sourceId??'';
  form.elements.eventId.disabled=true;
  getEl('task-save').textContent='บันทึกงาน';
  getEl('task-cancel').hidden=false;
  form.elements.title.focus();
}

function finishTaskEdit(){
  editingTask=null;
  const form=getEl('task-form');
  form.reset(); form.elements.eventId.disabled=false;
  getEl('task-save').textContent='เพิ่มงาน';
  getEl('task-cancel').hidden=true;
}

function encodeFile(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(Error('อ่านไฟล์ไม่ได้'));
    reader.onload=()=>resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}

for(const form of document.querySelectorAll('form[data-action]'))form.addEventListener('submit',event=>{
  event.preventDefault();
  const action=event.submitter?.value || form.dataset.action;
  void perform(async()=>{
    const data=fields(form);
    if(action==='attach-media'){
      const file=form.elements.file.files[0];
      if(!file||file.size>512*1024)throw Error('เลือกไฟล์ขนาดไม่เกิน 512 KiB');
      return change(action,{...data,mime:file.type||'text/plain',base64:await encodeFile(file)});
    }
    if(action==='tool')return change(action,{name:'crm.lookup',input:{query:data.query}});
    if(action==='propose-write')return change(action,{name:'crm.create',input:data});
    if(action==='task'&&editingTask)return change('update-task',{id:editingTask.id,
      title:data.title??'',assigner:data.assigner??'',owner:data.owner??'',dueAt:data.dueAt??null});
    return change(action,data);
  },result=>{
    if(action==='report'){
      const lines=['ตรวจ '+result.total+' ข้อความ'+(result.truncated?' · จำกัดเฉพาะข้อความล่าสุด':''),
        'งานเสร็จ '+result.taskCounts.done+' · งานค้าง '+result.taskCounts.open+' · เกินกำหนด '+result.taskCounts.overdue];
      if(result.highlights.length)lines.push('ประเด็น',...result.highlights.map(row=>row.text));
      if(result.decisions.length)lines.push('มติ',...result.decisions.map(row=>row.text));
      display('report-result',lines.join('\n'));
    }
    if(action==='availability'||action==='meeting')display('meeting-result',result.title?'เก็บร่าง '+result.title:
      (result.free?'ช่วงที่ตรวจว่าง':'พบช่วงเวลาชน')+'\n'+(result.local??result.clashes??[]).map(row=>row.title+' · '+displayTime(row.start)).join('\n'));
    if(action==='search-knowledge')display('knowledge-result',result.documents.map(doc=>doc.title+'\n'+doc.text).join('\n\n')||'ไม่พบเอกสารที่ตรง');
    if(action==='tool')display('tool-result',result.summary);
    if(action==='attach-media')display('media-result',result.text);
    if(action==='task'&&editingTask)finishTaskEdit();
    if(action==='task'&&result.needs?.length)display('notice','เพิ่มงานแล้ว ยังขาด '+result.needs.join(' และ '));
  });
});

getEl('inspect-media').onclick=()=>void perform(
  ()=>change('inspect-media',{eventId:getEl('media-event').value}),
  result=>display('media-result',[result.type,result.fileName,result.state,result.attachment?.text].filter(Boolean).join(' · ')),
);
getEl('task-cancel').onclick=finishTaskEdit;
getEl('room').onchange=()=>{
  state=undefined;
  for(const form of document.forms)form.reset();
  finishTaskEdit();
  for(const id of ['awaiting','triage','tasks','reminders','meetings','facts','attachments','requests','escalations','outbound','audit',
    'report-result','meeting-result','knowledge-result','media-result','tool-result'])getEl(id).replaceChildren();
  void refresh(true).catch(error=>display('notice',error.message));
};

(async()=>{
  const data=await json('/rooms');
  for(const room of data.rooms)rooms.set(room.id,room);
  getEl('room').replaceChildren(...[...rooms.values()].sort((a,b)=>a.name.localeCompare(b.name,'th'))
    .map(room=>new Option(room.name+(room.kind==='group'?' · กลุ่ม':' · ส่วนตัว'),room.id)));
  const params=new URLSearchParams(location.search);
  const target=[...rooms.values()].find(room=>room.account===params.get('account')&&room.chatRef===params.get('chat'));
  if(target)getEl('room').value=target.id;
  await refresh(true);
  setInterval(()=>{if(!busy&&state&&!document.hidden)void refresh().catch(error=>display('notice',error.message));},15000);
})().catch(error=>display('notice',error.message));
