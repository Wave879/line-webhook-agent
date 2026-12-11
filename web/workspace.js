const element=id=>document.getElementById(id);
const set=(id,text)=>{element(id).textContent=text;};
const roomPicker=element('room');
const formatDay=new Intl.DateTimeFormat('th-TH',{dateStyle:'long',timeZone:'Asia/Bangkok'});
const formatTime=new Intl.DateTimeFormat('th-TH',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Bangkok'});
const formatMonth=new Intl.DateTimeFormat('th-TH',{month:'long',year:'numeric',timeZone:'UTC'});
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',dateStyle:'short'});
const dateKey=value=>dayFormat.format(value);
const overdue=task=>task.status!=='done'&&task.dueAt!=null&&task.dueAt<Date.now();
const dueOrder=(a,b)=>(a.dueAt??Infinity)-(b.dueAt??Infinity);
let selectedDay=dateKey(Date.now());
let [year,month]=selectedDay.split('-').map(Number);
month--;
let tasks=[];
let meetings=[];
let sequence=0;

function node(tag,text,css){
  const item=document.createElement(tag);
  if(text) item.textContent=text;
  if(css) item.className=css;
  return item;
}
function fillList(id,rows,message){
  element(id).replaceChildren(...(rows.length?rows:[node('li',message,'empty')]));
}
function taskRow(task,short=false){
  const li=node('li');
  const info=node('div','','task-info');
  const due=task.dueAt==null?'ยังไม่มีกำหนดส่ง':formatDay.format(task.dueAt)+' '+formatTime.format(task.dueAt);
  info.append(node('strong',task.title),node('p',due));
  const names=[task.assigner&&'ผู้มอบหมาย '+task.assigner,task.assignee&&'ผู้รับผิดชอบ '+task.assignee].filter(Boolean);
  if(names.length) info.append(node('p',names.join(' · ')));
  const status=task.status==='done'?'เสร็จแล้ว':overdue(task)?'เกินกำหนด':task.status==='waiting'?'รอข้อมูล':'กำลังดำเนินการ';
  const label=short?formatTime.format(task.dueAt):status;
  li.append(info,node('span',label,'chip '+(task.status==='done'?'complete':overdue(task)?'late':'')));
  return li;
}
function meetingRow(meeting){
  const row=node('li');
  const info=node('div','','task-info');
  const ends=dateKey(meeting.end)===dateKey(meeting.start)?formatTime.format(meeting.end):formatDay.format(meeting.end)+' '+formatTime.format(meeting.end);
  info.append(node('strong',meeting.title),node('p',formatDay.format(meeting.start)+' '+formatTime.format(meeting.start)+'–'+ends));
  row.append(info,node('span','นัดหมาย','chip'));
  return row;
}
function renderTasks(){
  const active=tasks.filter(task=>task.status!=='done');
  const done=tasks.filter(task=>task.status==='done');
  const late=active.filter(overdue);
  set('metric-total',tasks.length);set('metric-active',active.length);set('metric-late',late.length);set('metric-done',done.length);
  const selected={all:tasks,active,done,late}[element('task-filter').value];
  fillList('task-list',[...selected].sort(dueOrder).map(task=>taskRow(task)),'ไม่มีงานในสถานะนี้');
  const now=Date.now();
  const upcoming=active.filter(task=>task.dueAt>=now&&task.dueAt<=now+7*86_400_000).sort(dueOrder).slice(0,5);
  fillList('upcoming-list',upcoming.map(task=>taskRow(task)),'ไม่มีงานที่จะครบกำหนดใน 7 วันข้างหน้า');
  const future=meetings.filter(meeting=>meeting.end>=now).sort((a,b)=>a.start-b.start).slice(0,5);
  fillList('appointment-list',future.map(meetingRow),'ยังไม่มีนัดหมายที่เผยแพร่');
}
function selectDay(key){
  selectedDay=key;
  for(const button of element('calendar').children) button.setAttribute('aria-pressed',String(button.dataset.day===key));
  set('agenda-date',formatDay.format(Date.parse(key+'T12:00:00+07:00')));
  const due=tasks.filter(task=>task.dueAt!=null&&dateKey(task.dueAt)===key).sort(dueOrder);
  const agenda=[...due.map(task=>({time:task.dueAt,row:taskRow(task,true)})),
    ...meetings.filter(meeting=>dateKey(meeting.start)===key).map(meeting=>({time:meeting.start,row:meetingRow(meeting)}))];
  fillList('agenda-list',agenda.sort((a,b)=>a.time-b.time).map(item=>item.row),'วันนี้ไม่มีงานครบกำหนดหรือนัดหมาย');
}
function renderCalendar(){
  const today=dateKey(Date.now());
  const dates=new Set([...tasks.filter(task=>task.dueAt!=null).map(task=>dateKey(task.dueAt)),...meetings.map(meeting=>dateKey(meeting.start))]);
  const first=new Date(Date.UTC(year,month,1));
  const days=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  set('month',formatMonth.format(first));
  const cells=Array.from({length:first.getUTCDay()},()=>node('span'));
  for(let day=1;day<=days;day++){
    const date=new Date(Date.UTC(year,month,day));
    const key=date.toISOString().slice(0,10);
    const button=node('button',String(day),dates.has(key)?'has-date':'');
    button.type='button';button.dataset.day=key;
    button.setAttribute('aria-label',formatDay.format(date)+(dates.has(key)?' มีกำหนดส่ง':''));
    if(key===today) button.setAttribute('aria-current','date');
    button.onclick=()=>selectDay(key);
    cells.push(button);
  }
  element('calendar').replaceChildren(...cells);
  selectDay(selectedDay);
}
function changeMonth(step){
  const target=new Date(Date.UTC(year,month+step,1));
  year=target.getUTCFullYear();month=target.getUTCMonth();
  const today=dateKey(Date.now()),first=target.toISOString().slice(0,10);
  selectedDay=today.startsWith(first.slice(0,7))?today:first;
  renderCalendar();
}
async function read(search=''){
  const response=await fetch('/api/workspace'+search);
  const result=await response.json();
  if(!response.ok) throw Error(result.error??'โหลดรายการงานไม่สำเร็จ');
  return result;
}
async function load(){
  const current=++sequence;
  const search='?'+new URLSearchParams({board:roomPicker.value});
  roomPicker.disabled=true;
  element('dashboard').hidden=true;
  set('notice','กำลังโหลดรายการงาน…');
  try {
    const board=await read(search);
    if(current!==sequence) return;
    tasks=board.tasks;
    meetings=board.meetings;
    set('room-title',board.title);
    set('room-status',tasks.length+' งานที่เปิดให้ตรวจสอบ');
    set('top-count',roomPicker.options.length+' รายการงาน · '+tasks.length+' งาน');
    history.replaceState(null,'','/'+search+location.hash);
    renderTasks();renderCalendar();
    element('top-count').hidden=false;
    element('connection').hidden=false;
    element('dashboard').hidden=false;
    set('notice','');
  } catch(error){
    if(current===sequence) {
      set('notice',error.message);
      await initialize(false);
    }
  } finally { if(current===sequence) roomPicker.disabled=false; }
}

roomPicker.onchange=()=>void load();
element('task-filter').onchange=renderTasks;
element('prev-month').onclick=()=>changeMonth(-1);
element('next-month').onclick=()=>changeMonth(1);
const theme=element('theme');
function setTheme(dark){
  document.documentElement.dataset.theme=dark?'dark':'light';
  theme.setAttribute('aria-pressed',String(dark));
  theme.title=dark?'โหมดสว่าง':'โหมดมืด';
  theme.setAttribute('aria-label',theme.title);
  theme.textContent=dark?'☀':'☾';
}
try{setTheme(localStorage.getItem('line-workspace-theme')==='dark');}catch{setTheme(false);}
theme.onclick=()=>{
  const dark=document.documentElement.dataset.theme!=='dark';
  setTheme(dark);
  try{localStorage.setItem('line-workspace-theme',dark?'dark':'light');}catch{}
};

async function initialize(loadBoard=true){
  try {
    const {boards}=await read();
    if(!boards.length){set('notice','ยังไม่มีรายการงานที่เปิดให้ตรวจสอบ');return;}
    roomPicker.replaceChildren(...boards.map(board=>new Option(board.title,board.id)));
    const requested=new URLSearchParams(location.search).get('board');
    if(boards.some(board=>board.id===requested)) roomPicker.value=requested;
    if(loadBoard) await load();
    else {
      element('dashboard').hidden=false;
      element('top-count').hidden=true;
      tasks=[];meetings=[];
      set('room-title','เลือกรายการงาน');
      set('room-status','เลือกจากรายการที่ยังเปิดให้ตรวจสอบ');
      roomPicker.selectedIndex=-1;
      renderTasks();renderCalendar();
    }
  } catch(error){set('notice',error.message);}
}
void initialize();
