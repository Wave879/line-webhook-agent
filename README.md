# LINE Webhook Agent

เว็บ Log และระบบคิว AI สำหรับบัญชี LINE ส่วนตัว ใช้ LINE Desktop ที่ล็อกอินอยู่บน Windows และ LINE Desktop MCP ส่งเหตุการณ์แบบลงลายเซ็นเข้า `/webhook` เก็บใน SQLite แล้วเลือกผู้ประมวลผลรายห้อง โหมดเริ่มต้นเก็บ Log อย่างเดียว

```text
LINE Desktop → MCP bridge → /webhook → Inbox + คิวถาวร
                                           ↓
                            OpenBot / n8n / Dify / OpenAI / Ollama
                                           ↓
                                ร่างใน Log → คิวส่งแบบเลือกเปิด
```

| หน้า | ใช้ทำอะไร |
| --- | --- |
| `/` | ดูและกรองเหตุการณ์ตามห้อง ผู้ส่ง และชนิดข้อความ พร้อมสถานะหรือร่างจาก Agent |
| `/chats` | จัดการ Watch แยกจากสิทธิ์ตอบ และดูว่าสถานะเข้าฮุกของแต่ละห้อง |
| `/agent` | อ่านคิว ประมวลผลร่าง และตรวจคำตอบ |
| `/agent/settings` | ตั้ง AI และสิทธิ์ ปฏิทิน งาน Google Drive คลังเอกสาร และบริบทแยกตามห้อง |
| `/workspace` | ลิงก์จากหลังบ้านไปยังหน้า CEO FLOW บนพอร์ตสำหรับคนทั่วไป |
| `/secretary` | คัดเรื่องรอตอบ จัดงาน นัดหมาย ความจำ เครื่องมือ และคิวส่งต่อคน |
| `/health` | ตรวจว่าเซิร์ฟเวอร์ตอบสนอง |

เมนู Webhook Log ใช้ร่วมกันบนหน้าหลังบ้านและส่งต่อห้องที่กำลังเลือก หน้าตรวจแชตและกลุ่มเปิด Log รายห้องได้จากชื่อห้อง

## หน้าเช็กงาน CEO FLOW

CEO FLOW เปิดเป็นเว็บอ่านอย่างเดียวบนพอร์ตแยก แสดงงานและนัดที่เลือกเผยแพร่ ตั้งชื่อรายการและเปิดเผยแพร่จาก **ตั้งค่า Agent → เผยแพร่งานใน CEO FLOW** แล้วเลือกแต่ละงานหรือนัดจากหน้า **เลขา** หน้าเช็กงานแสดงสถานะ กำหนดส่ง เวลานัด และชื่อผู้มอบหมายหรือผู้รับผิดชอบที่ผู้ดูแลตั้งใจกรอกสำหรับหน้าบ้าน

`npm run preview:secretary` เปิด [CEO FLOW](http://127.0.0.1:3037/) และ [Webhook Log หลังบ้าน](http://127.0.0.1:3036/) ด้วยข้อมูลจำลอง การติดตั้งจริงดู [คู่มือติดตั้ง](docs/DEPLOY.md)

## โครงสร้างโฟลเดอร์

| โฟลเดอร์ | เนื้อหา |
| --- | --- |
| `src/` | เซิร์ฟเวอร์และโมดูล `agent/`, `line/`, `storage/`, `integrations/`, `web/` |
| `web/` และ `fonts/` | HTML, CSS, JavaScript ฝั่งเบราว์เซอร์ และฟอนต์ |
| `assets/` และ `patches/` | แค็ตตาล็อกสติกเกอร์และแพตช์ LINE Desktop MCP |
| `scripts/` | สคริปต์เริ่มบริการ ติดตั้ง MCP และเปิดตัวอย่าง |
| `tests/` และ `docs/` | ชุดทดสอบและคู่มือติดตั้ง |

คำสั่งที่โฟลเดอร์หลักยังใช้ `npm start`, `npm test` และ `run-line-agent.ps1` ได้ ตัวอย่าง ENV อยู่ใน [.env.example](.env.example) หากคัดลอกเป็น `.env` ให้ใช้ `node --env-file=.env server.mjs` สำหรับรันเว็บโดยตรง ส่วนตัวรัน PowerShell ใช้ environment ของโปรเซสและค่า `-DataDir` ตามคู่มือติดตั้ง

## เริ่มใช้งาน

- **ติดตั้งจริง** ใช้ [DEPLOY.md](docs/DEPLOY.md) สำหรับ Windows และ [AGENT.md](docs/AGENT.md) สำหรับตัวประมวลผล AI กับการทำงานรายห้อง
- **ส่งให้ AI ช่วยขึ้นเซิร์ฟเวอร์** ใช้ [AI_HANDOFF.md](docs/AI_HANDOFF.md) พร้อมให้ AI อ่าน [AGENTS.md](AGENTS.md) ใน checkout
- **ทดสอบแบบไม่ต้องมี LINE หรือ API key** ใช้ Node.js 24 แล้วรัน `npm test` ไม่มี dependency ของแอปที่ต้องติดตั้งเพิ่ม
- **เปิดตัวจำลองโดยไม่มี LINE Desktop** ใช้ `npm start` แล้วเปิด [localhost:3000](http://127.0.0.1:3000/)
- **ทดลองหน้าเลขาด้วยข้อมูลสมมติ** ใช้ `npm run preview:secretary` แล้วเปิด [localhost:3036/secretary](http://127.0.0.1:3036/secretary) รายละเอียดอยู่ใน [คู่มือเลขา](docs/SECRETARY.md)

ตัวอ่านจริงใช้ [LINE Desktop MCP v3.3.9](https://github.com/bensonmaxai/line-desktop-mcp/releases/tag/v3.3.9) ซึ่งติดตั้งแยกตาม [คู่มือ Windows ของ upstream](https://github.com/bensonmaxai/line-desktop-mcp/blob/v3.3.9/docs/quickstart-windows.md) หากต้องการอ่านรหัสสติกเกอร์เพิ่ม `prepare-sticker-mcp.ps1` สร้างสำเนาตัวอ่านที่มีการปรับเฉพาะ metadata โดยคง checkout ต้นทางไว้

รุ่นที่ทดสอบกับ OpenBot ใช้ `openbot-cli run` รับคำตอบจาก Agent จริงด้วยข้อมูลสมมติใน Log แยก ทดสอบความจำ ค้นเอกสาร และเครื่องมืออ่านจำนวนข้อความ คิวส่งมีการทดสอบแบบจำลอง ฝั่งส่ง LINE จริงต้องเปิดโดยผู้ดูแลภายหลัง คลังความรู้ในแอปใช้การค้นตามคำ ส่วนการค้นเชิงความหมายทำผ่านระบบภายนอกได้

ข้อมูลแชต ฐาน SQLite รายชื่อห้อง ไฟล์ตั้งค่าเฉพาะเครื่อง และโทเคนเก็บไว้นอก Git ฟอนต์ Pixelify Sans ใช้ตาม [SIL Open Font License](fonts/OFL.txt)
