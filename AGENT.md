# LINE ส่วนตัว · Webhook · Agent

เส้นทางบน Windows คือ LINE Desktop → Desktop MCP → Webhook ที่ตรวจ HMAC → SQLite Inbox และคิว AI → ตัวประมวลผล AI → หน้า Log → คิวส่ง LINE เมื่อเปิดใช้งาน

## ตั้งค่าห้อง

1. เปิด Watch ที่หน้า **ตรวจแชตและกลุ่ม**
2. เปิด **ตั้งค่า Agent** (`/agent/settings`) แล้วเลือกห้อง ตัวประมวลผล และโหมด **เก็บ Log**, **ทำร่าง** หรือ **ส่งอัตโนมัติ** ห้องใหม่เริ่มที่เก็บ Log
3. กลุ่มทดสอบเลือกให้เรียกด้วย `@Ai+m` ได้ทุกตำแหน่ง รวมถึงแท็กอย่างเดียว หรือเลือกทุกข้อความเมื่อห้องอนุญาต ตั้งชื่อที่พิมพ์เรียกได้ในช่อง **ชื่อ LINE ที่ใช้เรียก** ระบบใช้รหัสบัญชีเมื่อ LINE มีข้อมูลการแท็ก ชื่อ **CEO LINE** เป็นตัวประมวลผลใน OpenBot
4. เพิ่มเอกสารใน **นำเข้าเอกสาร** สำหรับค้นตามคำจากห้องเดียวกัน และใส่พื้นหลังที่ต้องใช้ทุกครั้งใน **บริบทของ Agent** สำหรับการค้นเชิงความหมายให้ต่อคลังเวกเตอร์ใน n8n หรือ Knowledge Base ใน Dify
5. เลือกข้อความเดิมแล้วกด **สร้างร่างจากข้อความ** หรือส่งข้อความทดสอบจาก LINE หลังบันทึกการตั้งค่า ดูผลและตัวประมวลผลได้ทั้งหน้า Agent และหน้า Log

ข้อมูลสื่อเข้า Log ตามที่ตัวอ่าน LINE ยืนยันได้ ตัว Agent ในรุ่นนี้ประมวลผลข้อความตัวอักษร เครื่องมือที่ฝังมาให้คือ `room_message_count` สำหรับอ่านยอดเหตุการณ์ของห้องที่เรียกอยู่ ความจำเก็บบทสนทนาล่าสุดตามรหัสบัญชีและรหัสห้อง สถานะของคำตอบอยู่ในบริบทด้วยเพื่อให้แยกร่างออกจากข้อความที่ผู้ใช้เห็นแล้ว

## ปฏิทิน งาน และ Google Drive

- ปฏิทินและงานตั้งแยกแต่ละห้อง ค่า `Calendar ID` จะไปกับคำขออ่านเวลาว่างและคำขอสร้างนัดผ่าน `SECRETARY_TOOLS_URL` ตัวเชื่อมต้องกำหนดรายการ Calendar ID ที่บัญชีปลายทางมีสิทธิ์ใช้ หากเว้นว่างตัวเชื่อมใช้ค่าเดิม ส่วนผู้รับผิดชอบและกำหนดส่งเริ่มต้นใช้กับงานใหม่ที่ยังไม่ได้ระบุค่า กำหนด `0` คือ 23:59 น. ของวันที่สร้างตามเวลาไทย
- เปิด Drive API ใน Google Cloud และให้บัญชีที่ใช้เชื่อมมีสิทธิ์อ่านไฟล์ รับ refresh token ด้วย [OAuth สำหรับ Web Server](https://developers.google.com/identity/protocols/oauth2/web-server#offline) ใช้ scope ที่บัญชีอนุญาตให้อ่านไฟล์เป้าหมาย เช่น `https://www.googleapis.com/auth/drive.readonly` สำหรับบัญชีเฉพาะงานที่แชร์เฉพาะไฟล์ที่ต้องใช้
- ตั้ง `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN` ใน environment หรือ secret store ของบริการ แล้วเริ่มบริการใหม่ เลือกห้องและบันทึก **เปิดนำเข้าจาก Drive ในห้องนี้** กดทดสอบการเชื่อมต่อ แล้วใส่ลิงก์หรือ ID ของไฟล์
- Drive นำเข้า Google Docs เป็นข้อความ และรองรับไฟล์ UTF-8 TXT, MD, CSV, JSON สูงสุด 60,000 ตัวอักษรต่อไฟล์ ครั้งถัดไปที่นำเข้า ID เดิมในห้องเดิม ระบบอัปเดตสำเนาในคลัง การปิด Drive ยกเลิกสิทธิ์นำเข้าครั้งถัดไป ลบสำเนาที่นำเข้าแล้วได้จากรายการเอกสาร
- บริบทประจำห้องส่งเป็น `roomBackground` ให้ตัวประมวลผลที่เชื่อมอยู่ ถือเป็นข้อมูลของห้อง คลังเอกสารส่งเฉพาะส่วนที่ค้นพบ โหมดทดสอบในเครื่องตอบตามคำสั่งจำลอง
- `npm run preview:secretary` เปิดหน้า [ตั้งค่า Agent](http://127.0.0.1:3036/agent/settings) ด้วยห้อง ทะเบียน Calendar และ Drive จำลอง ใช้ ID `drive_example_01` ทดสอบนำเข้าได้หลังเปิดสิทธิ์ Drive ของห้อง

## ตัวประมวลผลที่เลือกได้

ตั้งค่าใน environment ของโปรเซสเซิร์ฟเวอร์ก่อนเริ่มทำงาน คีย์และโทเคนไม่แสดงในหน้า Log

| ตัวประมวลผล | ตัวแปร |
| --- | --- |
| ทดสอบในเครื่อง | ไม่มี ใช้คำสั่ง `จำว่า …`, `จำอะไร`, `นับข้อความ` และถามคำจากเอกสารที่เพิ่มไว้ ใช้ทดสอบวงจรและส่ง LINE จริงไม่ได้ |
| OpenBot | ตั้ง `OPENBOT_CLI_PATH` และ `OPENBOT_AGENT_BINDINGS` สำหรับ CLI ของ OpenBot หรือใช้ `OPENBOT_AGENT_URL` และ `OPENBOT_AGENT_TOKEN` กับ adapter ที่ใช้สัญญาด้านล่าง |
| n8n | `N8N_AGENT_URL` สำหรับ Production Webhook และ `N8N_AGENT_TOKEN` เมื่อปลายทางตรวจ Bearer token |
| Dify Chatflow | `DIFY_API_KEY` และ `DIFY_AGENT_URL` เมื่อโฮสต์เอง ค่าเริ่มต้นเป็น Cloud Chat API ตัวเชื่อมเก็บ `conversation_id` แยกตามห้อง กำหนด Knowledge Base และเครื่องมือใน Chatflow ของ Dify |
| OpenAI Responses | `LINE_AGENT_OPENAI_KEY` หรือ `OPENAI_API_KEY` และ `LINE_AGENT_OPENAI_MODEL` ใช้บริบทและเอกสารที่ระบบค้นให้ พร้อมเครื่องมืออ่านสถิติห้อง |
| Ollama | `LINE_AGENT_OLLAMA_MODEL` และ `LINE_AGENT_OLLAMA_URL` ตามต้องการ ค่าเริ่มต้นเป็น `http://127.0.0.1:11434/api/chat` เลือกโมเดลที่รองรับ tool calling หากห้องต้องใช้เครื่องมือ |

OpenBot และ n8n รับ JSON แบบเดียวกันผ่าน POST

```json
{
  "jobId": "uuid",
  "conversationKey": "opaque-room-key",
  "input": "คำถามจาก LINE",
  "history": [{"input": "ข้อความก่อนหน้า", "answer": "คำตอบ", "status": "sent"}],
  "documents": [{"id": "doc-id", "title": "คู่มือ", "text": "เนื้อหาที่ค้นได้"}],
  "permittedData": {"room_message_count": 12}
}
```

คืน HTTP 200 และ JSON เช่น `{"answer":"คำตอบ","citations":["doc-id"],"tools":["room_message_count"]}` โดย `citations` และ `tools` เป็นฟิลด์เสริม Webhook ผูกคำตอบกับห้องและข้อความต้นทางเอง การตั้งค่าการส่งจากผลที่ Agent คืนมาจึงไม่มีผล

สำหรับ **OpenBot CLI ที่ติดมากับแอป** ให้เปิด **Permissions → Local scripts** ใน Agent ที่จะใช้ แล้วตรวจด้วย `node <path-to-openbot-cli.mjs> list` บน Windows ไฟล์ CLI ปกติอยู่ใน `%LOCALAPPDATA%\Programs\OpenBot\resources\cli\openbot-cli.mjs` หน้าแชร์ `openbot.run/agents/...` ใช้ติดตั้งเทมเพลต ส่วน CLI ต้องเลือก Agent ที่ติดตั้งและเปิดสิทธิ์แล้ว

`OPENBOT_AGENT_BINDINGS` เป็น JSON array ที่แต่ละรายการมี `account`, `chat`, และ `agent` ใช้รหัสบัญชีและห้องจากทะเบียน Log และใช้ ID ของ Agent จาก CLI จัด Agent แยกต่อห้องเพื่อไม่ให้บทสนทนาภายใน OpenBot ปะปนกัน ตัวเชื่อมใช้ `run --wait --json` พร้อม idempotency key ของงาน และหยุดรอเมื่อหมดเวลาโดยไม่สั่งรันซ้ำอัตโนมัติ

สำหรับ **CEO LINE** ให้ตรวจจาก `openbot-cli list --json` ว่าชื่อตรงและมีเพียงหนึ่งรายการ แล้วใช้ ID ที่ได้ผูกกับห้องที่ตั้งใจเปิด โดยเลือก OpenBot ในโหมด **ทำร่าง** คำสั่งบันทึกงานและนัดจัดการใน Webhook แล้วส่งผลเป็น `secretaryResult` ให้ CEO LINE ใช้ตอบ ส่วนคำถามทั่วไปส่งบริบทและเอกสารที่ค้นได้ของห้องนั้น

สำหรับ n8n ตั้ง **Webhook (POST)** ให้รอผลจาก **Respond to Webhook** ต่อ AI Agent กับ Chat Model ส่ง `input`, `history` และ `documents` เป็นข้อมูลประกอบ แล้วแปลงผลเป็น JSON ตามสัญญาข้างต้น เมื่อใช้ **Postgres Chat Memory** ให้ใช้ `conversationKey` เป็น Session Key และตั้งคลังเอกสารตามสิทธิ์ห้องก่อนให้ Agent ค้นหรือเรียกเครื่องมือที่แตะระบบงาน

## รันต่อเนื่องและส่งกลับ

`run-line-agent.ps1` ใช้ดูแลเซิร์ฟเวอร์ ตัวอ่าน Watch และตัวอ่านย้อนหลัง แยก Log ของแต่ละโปรเซสและเริ่มใหม่เมื่อโปรเซสหยุด ตัวอย่างสำหรับ PowerShell

```powershell
.\run-line-agent.ps1 -McpDir 'C:\Tools\line-mcp' -Node 'node' -Python 'C:\Tools\line-mcp\.venv\Scripts\python.exe' -SqliteDll 'C:\Tools\sqlite3mc_x64.dll' -DataDir 'C:\LINE-data' -Port 3034
```

สำหรับย้ายจากระบบเดิม ให้ชี้ `-DataDir` ไปยังไดเรกทอรีที่มี `line-log.sqlite`, `line-desktop-rooms.json` และ `line-desktop-sender-aliases.json` แล้วหยุดตัวอ่านเดิมก่อนเปิดตัวใหม่ เส้นทาง LINE ส่วนตัวยังต้องใช้ Windows ที่เปิดอยู่และ LINE Desktop ที่ล็อกอินอยู่ ตั้งให้ supervisor เริ่มใหม่ในเซสชัน Windows ของผู้ปฏิบัติงานถ้าต้องการให้เริ่มหลังรีบูต

เปิดส่งจริงด้วย `-EnableSender -CuaDriver 'C:\Tools\cua-driver.exe'` เฉพาะเมื่อทราบห้องและกติกาการส่งแล้ว ตัวส่งใช้รหัสบัญชี รหัสแชต และ idempotency key ที่ผูกกับงาน หากยืนยันรายการใน LINE เครื่องนี้ไม่ได้ งานจะอยู่ที่ **ต้องตรวจผลการส่ง** และไม่ส่งซ้ำ ต้องตรวจใน LINE แล้วบันทึกผลในหน้า Agent การยืนยันในเครื่องและการยืนยันการส่งถึงผู้รับเป็นคนละสถานะ

## รันทดสอบ

```powershell
node --test .\agent.test.mjs
```

การทดสอบใช้ HTTP และ LINE MCP จำลองบน localhost ครอบคลุมการลงลายเซ็น กันซ้ำ แยกความจำของกลุ่มกับส่วนตัว ค้นเอกสาร เครื่องมืออ่านข้อมูล ตัวเชื่อมทั้งห้า การหยุดแล้วเปิดฐานข้อมูลเดิม และเส้นทางคิวส่งที่ไม่ส่งซ้ำเมื่อยังยืนยันผลไม่ได้
