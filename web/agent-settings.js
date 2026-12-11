const element=id=>document.getElementById(id);
const settings=element('settings');
const roomPicker=element('room');
const notice=element('notice');
const forms={agent:element('agent-form'),permissions:element('permissions-form'),work:element('work-form'),
  drive:element('drive-form'),import:element('drive-import'),knowledge:element('knowledge-form'),context:element('context-form'),
  publication:element('publication-form')};
const providers={demo:'ทดสอบในเครื่อง',openbot:'OpenBot',n8n:'n8n',dify:'Dify',openai:'OpenAI',ollama:'Ollama'};
const scope=new Map();
let active;
let state;
let busy=false;

async function json(url,body) {
  const response=await fetch(url,body===undefined?undefined:{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json();
  if (!response.ok) throw Error(data.error??'ทำรายการไม่สำเร็จ');
  return data;
}

function post(path,action,fields={}) {
  return json(path,{...active,...fields,action});
}

function driveButtons() {
  const available=state?.driveConfigured&&state.work.driveEnabled&&!busy;
  element('drive-check').disabled=!available;
  forms.import.querySelector('button').disabled=!available;
  element('calendar-check').disabled=busy||!state?.work.calendarConnected||!state?.secretaryPolicy.connectorRead;
}

function showDocuments() {
  const rows=state.documents.map(doc=>{
    const row=document.createElement('li');
    const title=document.createElement('span');
    title.textContent=doc.title;
    const remove=document.createElement('button');
    remove.type='button';
    remove.textContent='ลบ';
    remove.setAttribute('aria-label','ลบ '+doc.title);
    remove.onclick=()=>{
      if (confirm('ลบเอกสารนี้ออกจากคลังของห้อง?')) void run(async()=>{
        await post('/api/agent','remove-document',{id:doc.id});
        await refreshDocuments();
        return 'ลบเอกสารแล้ว';
      });
    };
    row.append(title,remove);
    return row;
  });
  if (!rows.length) {
    const empty=document.createElement('li');
    empty.textContent='ยังไม่มีเอกสาร';
    rows.push(empty);
  }
  element('documents').replaceChildren(...rows);
}

function refreshDrive() {
  element('drive-status').textContent=state.driveConfigured
    ? (state.work.driveEnabled?'เปิดนำเข้าในห้องนี้ · ทดสอบการเชื่อมต่อได้':'ปิดนำเข้าในห้องนี้')
    : 'รอตั้งค่า Google Drive OAuth บนเซิร์ฟเวอร์';
  driveButtons();
}

function render() {
  const policy=forms.agent.elements;
  policy.provider.replaceChildren(...Object.entries(state.providers).map(([id,ready])=>{
    const option=new Option((providers[id]??id)+(ready?'':' · ยังไม่พร้อม'),id);
    option.disabled=!ready&&id!==state.policy.provider;
    return option;
  }));
  for (const key of ['provider','mode','trigger','callName']) policy[key].value=state.policy[key];
  policy.mode.querySelector('[value="auto"]').disabled=!state.allowSend;
  element('send-status').textContent=state.allowSend?'เซิร์ฟเวอร์เปิดตัวส่ง LINE':'เซิร์ฟเวอร์ปิดการส่ง LINE จริง';
  const permissions=forms.permissions.elements;
  permissions.role.value=state.secretaryPolicy.role;
  for (const key of ['connectorRead','connectorWrite','media']) permissions[key].checked=state.secretaryPolicy[key];
  const work=forms.work.elements;
  for (const key of ['calendarId','defaultOwner','defaultDueDays']) work[key].value=state.work[key]??'';
  element('calendar-status').textContent=state.work.calendarConnected?'ตั้งค่าตัวเชื่อม Calendar บนเซิร์ฟเวอร์แล้ว':'ใช้ปฏิทินในหน้าเลขา · ยังไม่มีตัวเชื่อม Calendar ภายนอก';
  forms.drive.elements.driveEnabled.checked=state.work.driveEnabled;
  forms.context.elements.body.value=state.background;
  forms.publication.elements.title.value=state.publicBoard?.title??'';
  forms.publication.elements.enabled.checked=state.publicBoard?.enabled??false;
  forms.knowledge.reset();
  forms.import.reset();
  refreshDrive();
  showDocuments();
  settings.hidden=false;
}

async function refreshDocuments() {
  const data=await json('/api/agent/settings?'+new URLSearchParams(active));
  state.documents=data.documents;
  showDocuments();
}

async function run(operation) {
  if (busy||!active) return;
  busy=true;
  roomPicker.disabled=true;
  driveButtons();
  notice.textContent='กำลังทำรายการ…';
  try { notice.textContent=await operation()??'บันทึกแล้ว'; }
  catch (error) { notice.textContent=error.message; }
  finally { busy=false;roomPicker.disabled=false;driveButtons(); }
}

function submit(form,operation) {
  form.onsubmit=event=>{
    event.preventDefault();
    const values=Object.fromEntries(new FormData(form));
    void run(()=>operation(values));
  };
}

submit(forms.agent,async values=>{
  await post('/api/agent','policy',values);
  return 'บันทึกการทำงานแล้ว';
});
submit(forms.permissions,async values=>{
  state.secretaryPolicy=await post('/api/agent/settings','set-policy',{role:values.role,connectorRead:!!values.connectorRead,
    connectorWrite:!!values.connectorWrite,media:!!values.media});
  return 'บันทึกสิทธิ์แล้ว';
});
submit(forms.work,async values=>{
  values.defaultDueDays=values.defaultDueDays===''?null:Number(values.defaultDueDays);
  state.work=await post('/api/agent/settings','set-work-settings',values);
  return 'บันทึกปฏิทินและงานแล้ว';
});
submit(forms.publication,async values=>{
  await post('/api/agent/settings','set-public-board',{title:values.title,enabled:!!values.enabled});
  return 'บันทึกการเผยแพร่แล้ว';
});
element('calendar-check').onclick=()=>void run(async()=>{
  const start=Date.now();
  await post('/api/secretary','availability',{start,end:start+3_600_000,external:true});
  return 'ทดสอบอ่านปฏิทินสำเร็จ';
});
submit(forms.drive,async values=>{
  state.work=await post('/api/agent/settings','set-work-settings',{driveEnabled:!!values.driveEnabled});
  refreshDrive();
  return 'บันทึกสิทธิ์ Drive แล้ว';
});
element('drive-check').onclick=()=>void run(async()=>{
  await post('/api/agent/settings','drive-test');
  element('drive-status').textContent='เชื่อมต่อ Google Drive ได้';
  return 'ทดสอบการเชื่อมต่อสำเร็จ';
});
submit(forms.import,async values=>{
  const file=await post('/api/agent/settings','drive-import',values);
  forms.import.reset();
  await refreshDocuments();
  return 'นำเข้าแล้ว · '+file.title;
});
submit(forms.knowledge,async values=>{
  await post('/api/agent','add-document',values);
  forms.knowledge.reset();
  await refreshDocuments();
  return 'บันทึกเอกสารเข้าคลังแล้ว';
});
submit(forms.context,async values=>{
  await post('/api/agent/settings','background',values);
  return 'บันทึกบริบทแล้ว';
});

element('local-file').onchange=async event=>{
  const input=event.currentTarget;
  const file=input.files[0];
  if (!file) return;
  input.value='';
  const room=active;
  try {
    if (file.size>240_000||!(/\.(txt|md|csv|json)$/i.test(file.name))) throw Error('เลือกไฟล์ข้อความขนาดไม่เกิน 240 KB');
    const body=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
    if (!body.trim()||body.length>60_000) throw Error('ไฟล์ต้องมีข้อความและไม่เกิน 60,000 ตัวอักษร');
    if (room!==active) return;
    forms.knowledge.elements.title.value=file.name.slice(0,140);
    forms.knowledge.elements.body.value=body;
    notice.textContent='อ่านไฟล์แล้ว ตรวจเนื้อหาแล้วกดบันทึกเข้าคลัง';
  } catch (error) { if (room===active) notice.textContent=error instanceof TypeError?'อ่านไฟล์ UTF-8 ไม่ได้':error.message; }
};

roomPicker.onchange=()=>{
  settings.hidden=true;
  active=scope.get(roomPicker.value);
  if (!active) return;
  const query=new URLSearchParams(active);
  history.replaceState(null,'','/agent/settings?'+query+location.hash);
  window.setNavigationRoom(active.account,active.chat);
  void run(async()=>{
    state=await json('/api/agent/settings?'+query);
    render();
    return '';
  });
};

async function initialize() {
  const {rooms}=await json('/rooms');
  const options=rooms.sort((a,b)=>a.name.localeCompare(b.name,'th')).map(room=>{
    scope.set(room.id,{account:room.account,chat:room.chatRef});
    return new Option(room.name+(room.kind==='group'?' · กลุ่ม':' · ส่วนตัว'),room.id);
  });
  roomPicker.replaceChildren(...options);
  if (!options.length) { roomPicker.disabled=true;notice.textContent='ยังไม่มีห้องในทะเบียน';return; }
  const query=new URLSearchParams(location.search);
  const match=rooms.find(room=>room.account===query.get('account')&&room.chatRef===query.get('chat'));
  if (match) roomPicker.value=match.id;
  roomPicker.onchange();
}

initialize().catch(error=>{notice.textContent=error.message;});
