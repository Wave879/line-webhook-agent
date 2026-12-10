const element=id=>document.getElementById(id);
const formatDay=new Intl.DateTimeFormat('th-TH',{dateStyle:'long',timeZone:'Asia/Bangkok'});
const formatTime=new Intl.DateTimeFormat('th-TH',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Bangkok'});
const formatMonth=new Intl.DateTimeFormat('th-TH',{month:'long',year:'numeric',timeZone:'UTC'});
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',dateStyle:'short'});
const dateKey=value=>dayFormat.format(value);
const roomPicker=element('room');
const taskDialog=element('task-dialog');
const taskForm=element('task-form');
const rooms=new Map();
const modes={off:'เก็บ Log',draft:'ทำร่าง',auto:'ส่งอัตโนมัติ'};
const jobLabels={queued:'รอ AI',processing:'กำลังทำ',draft:'ได้ร่าง',reply_queued:'รอส่ง',sending:'กำลังส่ง',
  sent:'ยืนยันส่งแล้ว',failed:'AI ล้มเหลว',send_failed:'ส่งไม่สำเร็จ',send_unknown:'รอตรวจผล',cancelled:'ยกเลิก'};
let active,state,jobs=[];
let selectedDay=dateKey(Date.now());
let [year,month]=selectedDay.split('-').map(Number);
month--;
let saving=false;
let loadSequence=0;

function node(tag,text,css) {
  const value=document.createElement(tag);
  if(text) value.textContent=text;
  if(css) value.className=css;
  return value;
}

async function json(url,body) {
  const response=await fetch(url,body===undefined?undefined:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json();
  if (!response.ok) throw Error(data.error??'ทำรายการไม่สำเร็จ');
  return data;
}

const scope=room=>({account:room.account,chat:room.chatRef});
const query=room=>new URLSearchParams(scope(room));
const set=(id,text)=>{element(id).textContent=text;};
const overdue=task=>task.status!=='done'&&task.dueAt!=null&&task.dueAt<Date.now();

function fillList(id,rows,message) {
  element(id).replaceChildren(...(rows.length?rows:[node('li',message,'empty')]));
}

function rowText(title,body) {
  const block=node('div','','task-info');
  block.append(node('strong',title));
  if(body) block.append(node('p',body));
  return block;
}

function renderTasks() {
  const tasks=state.tasks;
  const open=tasks.filter(task=>task.status!=='done');
  const late=open.filter(overdue);
  const done=tasks.filter(task=>task.status==='done');
  set('metric-total',tasks.length);
  set('metric-active',open.length);
  set('metric-done',done.length);
  set('metric-late',late.length);
  const filter=element('task-filter').value;
  const selection={active:open,all:tasks,done,late}[filter];
  const rows=[...selection].sort((a,b)=>(a.dueAt??Infinity)-(b.dueAt??Infinity)||a.createdAt-b.createdAt).map(task=>{
    const li=node('li');
    const complete=task.status==='done';
    const toggle=node('button',complete?'↶':'✓','task-check');
    toggle.type='button';
    toggle.setAttribute('aria-label',(complete?'เปิดงานอีกครั้ง ':'ทำเสร็จ ')+task.title);
    toggle.onclick=()=>void save({action:'update-task',id:task.id,status:complete?'open':'done'});
    const body=[task.owner||'ยังไม่ระบุผู้รับผิดชอบ',task.dueAt?formatDay.format(task.dueAt)+' '+formatTime.format(task.dueAt):'ยังไม่มีกำหนดส่ง'].join(' · ');
    const status=complete?'เสร็จแล้ว':overdue(task)?'เกินกำหนด':task.status==='waiting'?'รอ':'เปิด';
    li.append(toggle,rowText(task.title,body),node('span',status,'chip '+(complete?'complete':overdue(task)?'late':'')));
    return li;
  });
  fillList('task-list',rows,'ไม่มีงานในสถานะนี้');
}

function calendarItems() {
  return [...state.tasks.filter(task=>task.dueAt!=null).map(task=>({title:task.title,time:task.dueAt,kind:'กำหนดส่ง'})),
    ...state.meetings.map(meeting=>({title:meeting.title,time:meeting.start,kind:meeting.state==='confirmed'?'นัดหมาย':'ร่างนัด'}))];
}

function selectDay(key,items) {
  selectedDay=key;
  for (const button of element('calendar').children) button.setAttribute('aria-pressed',String(button.dataset.day===key));
  set('agenda-date',formatDay.format(Date.parse(key+'T12:00:00+07:00')));
  const rows=items.filter(item=>dateKey(item.time)===key).sort((a,b)=>a.time-b.time).map(item=>{
    const li=node('li');
    li.append(rowText(item.title,item.kind),node('span',formatTime.format(item.time),'chip'));
    return li;
  });
  fillList('agenda-list',rows,'วันนี้ไม่มีงานครบกำหนดหรือนัดหมาย');
}

function renderCalendar() {
  const today=dateKey(Date.now());
  const items=calendarItems();
  const dates=new Set(items.map(item=>dateKey(item.time)));
  const first=new Date(Date.UTC(year,month,1));
  const offset=first.getUTCDay();
  const days=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  set('month',formatMonth.format(first));
  const cells=Array.from({length:offset},()=>node('span'));
  for (let day=1;day<=days;day++) {
    const date=new Date(Date.UTC(year,month,day));
    const key=date.toISOString().slice(0,10);
    const button=node('button',String(day),dates.has(key)?'has-date':'');
    button.type='button';
    button.dataset.day=key;
    button.setAttribute('aria-label',formatDay.format(date)+(dates.has(key)?' มีกำหนดส่งหรือนัดหมาย':''));
    if(key===today) button.setAttribute('aria-current','date');
    button.onclick=()=>selectDay(key,items);
    cells.push(button);
  }
  element('calendar').replaceChildren(...cells);
  selectDay(selectedDay,items);
}

function changeMonth(step) {
  const target=new Date(Date.UTC(year,month+step,1));
  year=target.getUTCFullYear();
  month=target.getUTCMonth();
  const today=dateKey(Date.now());
  const first=target.toISOString().slice(0,10);
  selectedDay=today.startsWith(first.slice(0,7))?today:first;
  renderCalendar();
}

function render() {
  set('room-title',active.name);
  set('room-kind',active.kind==='group'?'กลุ่ม LINE':'แชตส่วนตัว');
  set('watch',state.watched?'เปิด':'ปิด');
  set('agent-mode',modes[state.agentPolicy.mode]??'ไม่ทราบ');
  set('room-status',state.inbox.awaiting.length?state.inbox.awaiting.length+' เรื่องรอตอบใน Log':'ไม่มีเรื่องรอตอบใน Log');
  set('top-count',rooms.size+' ห้อง  ·  '+state.tasks.length+' งาน');
  element('top-count').hidden=false;
  element('connection').hidden=false;
  renderTasks();
  renderCalendar();
  set('answer-count','('+jobs.filter(job=>job.answer).length+' รายการ)');
  fillList('job-list',jobs.slice(0,5).map(job=>{
    const li=node('li');
    const status=jobLabels[job.status]??job.status;
    const at=formatDay.format(job.updatedAt)+' · '+formatTime.format(job.updatedAt);
    li.append(rowText(at,job.answer||''),node('span',status,'chip'));
    return li;
  }),'ยังไม่มีกิจกรรม Agent ในห้องนี้');
  element('dashboard').hidden=false;
}

async function load(room,{silent=false}={}) {
  const sequence=++loadSequence;
  const args=query(room);
  if(!silent) {
    active=room;
    element('dashboard').hidden=true;
    element('task-filter').value='active';
    set('notice','กำลังโหลดห้อง…');
    history.replaceState(null,'','/workspace?'+args+location.hash);
    window.setNavigationRoom(room.account,room.chatRef);
    for(const link of document.querySelectorAll('[data-room-link]')) link.href=link.dataset.roomLink+'?'+args;
  }
  const [roomData,agentData]=await Promise.all([json('/api/secretary?'+args),json('/api/agent?'+args)]);
  if(sequence!==loadSequence||active!==room) return;
  state=roomData;
  jobs=agentData.jobs;
  set('notice','');
  render();
}

async function save(fields,{create=false}={}) {
  if(saving||!active) return;
  const room=active;
  const submit=taskForm.querySelector('[type="submit"],button:not([type])');
  saving=true;
  roomPicker.disabled=true;
  submit.disabled=true;
  element('cancel-task').disabled=true;
  set(create?'task-feedback':'notice','กำลังบันทึก…');
  try {
    const result=await json('/api/secretary',{...scope(room),...fields});
    if(create) taskDialog.close();
    try { await load(room,{silent:true}); }
    catch { set('notice','บันทึกแล้ว · โหลดข้อมูลล่าสุดไม่สำเร็จ');return; }
    set('notice',result.needs?.length?'เพิ่มงานแล้ว · ยังขาด '+result.needs.join(' และ '):'บันทึกงานแล้ว');
  } catch(error) { set(create?'task-feedback':'notice',error.message); }
  finally {saving=false;roomPicker.disabled=false;submit.disabled=false;element('cancel-task').disabled=false;}
}

roomPicker.onchange=()=>{
  const room=rooms.get(roomPicker.value);
  if(room) void load(room).catch(error=>{if(active===room)set('notice',error.message);});
};
element('task-filter').onchange=renderTasks;
element('prev-month').onclick=()=>changeMonth(-1);
element('next-month').onclick=()=>changeMonth(1);
const theme=element('theme');
function setTheme(dark) {
  document.documentElement.dataset.theme=dark?'dark':'light';
  theme.setAttribute('aria-pressed',String(dark));
  const label=dark?'โหมดสว่าง':'โหมดมืด';
  theme.setAttribute('aria-label',label);
  theme.title=label;
  theme.textContent=dark?'☀':'☾';
}
try { setTheme(localStorage.getItem('line-workspace-theme')==='dark'); } catch { setTheme(false); }
theme.onclick=()=>{
  const dark=document.documentElement.dataset.theme!=='dark';
  setTheme(dark);
  try { localStorage.setItem('line-workspace-theme',dark?'dark':'light'); } catch {}
};
element('new-task').onclick=()=>{
  if(saving) return;
  taskForm.reset();
  set('task-feedback','');
  set('task-room',active.name);
  taskDialog.showModal();
};
element('cancel-task').onclick=()=>taskDialog.close();
taskDialog.oncancel=event=>{if(saving) event.preventDefault();};
taskForm.onsubmit=event=>{
  event.preventDefault();
  const {title,owner,due}=Object.fromEntries(new FormData(taskForm));
  void save({action:'task',title,owner,...(due?{dueAt:due+'+07:00'}:{})},{create:true});
};

async function initialize() {
  const data=await json('/rooms');
  const options=data.rooms.sort((a,b)=>a.name.localeCompare(b.name,'th')).map(room=>{
    rooms.set(room.id,room);
    return new Option(room.name+(room.kind==='group'?' · กลุ่ม':' · ส่วนตัว'),room.id);
  });
  roomPicker.replaceChildren(...options);
  if(!options.length) {set('notice','ยังไม่มีห้องในทะเบียน');return;}
  const params=new URLSearchParams(location.search);
  const linked=[...rooms.values()].find(room=>room.account===params.get('account')&&room.chatRef===params.get('chat'));
  if(linked) roomPicker.value=linked.id;
  roomPicker.disabled=false;
  await load(rooms.get(roomPicker.value));
}

initialize().catch(error=>set('notice',error.message));
