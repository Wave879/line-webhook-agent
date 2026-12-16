const form = document.querySelector('#mcp-form');
const fields = [...form.querySelectorAll('input')];
const save = document.querySelector('#mcp-save');
const useCurrent = document.querySelector('#mcp-current');
const notice = document.querySelector('#mcp-notice');
let config;

function showNotice(message, error = false) {
  notice.textContent = message;
  notice.dataset.error = String(error);
}

function setFields(values) {
  for (const field of fields) {
    const current = config.current[field.name];
    field.value = values[field.name];
    field.nextElementSibling.textContent = values[field.name] === current ? '' : 'กำลังใช้ ' + (current || 'ค่าเริ่มต้น');
  }
}

function render(data) {
  config = data;
  document.querySelector('#mcp-version').textContent = data.version ? 'v' + data.version : 'ยังตรวจไม่พบ';
  document.querySelector('#mcp-transport').textContent = 'Node.js / ' + data.transport;
  document.querySelector('#mcp-sender').textContent = data.allowSend ? 'เปิดตามสิทธิ์ห้อง' : 'ปิด';
  document.querySelector('#mcp-state').textContent = data.savedError ? 'อ่านค่าที่บันทึกไม่ได้' :
    data.pending ? 'รอเปิดตัวรันใหม่' : 'ใช้ค่าปัจจุบัน';
  setFields(data.saved ?? data.current);
  for (const field of fields) field.readOnly = !data.editable;
  form.elements.LINE_MCP_CUA_DRIVER.required = data.allowSend;
  document.querySelector('#mcp-actions').hidden = !data.editable;
  form.hidden = false;
}

async function request(options) {
  const response = await fetch('/api/mcp/config', options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'เปิดค่าตั้งค่า MCP ไม่สำเร็จ');
  return data;
}

useCurrent.addEventListener('click', () => {
  setFields(config.current);
  showNotice('กรอกค่าที่กำลังใช้ลงในฟอร์มแล้ว กดบันทึกเพื่อใช้เป็นค่ารอบถัดไป');
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!config.editable) return;
  save.disabled = useCurrent.disabled = true;
  const payload = Object.fromEntries(new FormData(form));
  form.querySelector('fieldset').disabled = true;
  try {
    render(await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }));
    showNotice(config.pending ? 'ตรวจพาธและบันทึกแล้ว ค่าใหม่จะใช้เมื่อเปิดตัวรัน LINE Agent ใหม่ทั้งชุด' : 'ตรวจพาธและบันทึกแล้ว ค่าตรงกับที่กำลังใช้');
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    form.querySelector('fieldset').disabled = false;
    save.disabled = useCurrent.disabled = false;
  }
});

request().then(data => {
  render(data);
  if (data.savedError) showNotice('อ่านไฟล์ตั้งค่าที่บันทึกไม่ได้ กดบันทึกจากค่าปัจจุบันเพื่อสร้างไฟล์ใหม่', true);
  else if (!data.editable) showNotice('โหมดอ่านอย่างเดียว ใช้ตัวรัน LINE Agent บน Windows เพื่อบันทึกค่า');
}).catch(error => {
  document.querySelector('#mcp-state').textContent = 'โหลดไม่สำเร็จ';
  showNotice(error.message, true);
});
