# ติดตั้ง LINE Webhook Agent บนเซิร์ฟเวอร์

ดูชื่อและตัวอย่างค่าตัวแปรของบริการใน [`.env.example`](../.env.example) คำสั่ง PowerShell ในคู่มือนี้ให้รันจากโฟลเดอร์หลักของโปรเจกต์

## เลือกโครงสร้าง

| เครื่อง | ใช้กับอะไร |
| --- | --- |
| **Windows เครื่องเดียว** | รูปแบบแนะนำและใกล้กับที่ทดสอบ ใช้ LINE Desktop ที่ล็อกอินอยู่, MCP bridge, Webhook, SQLite และ OpenBot CLI ภายใต้บัญชี Windows เดียวกัน |
| **Windows + เซิร์ฟเวอร์ Linux** | ให้ Windows อ่านและส่ง LINE ส่วน Linux เก็บ Webhook, SQLite และเรียก AI ผ่าน HTTP ใช้ tunnel ที่รับรองตัวตนเพื่อเชื่อม loopback ทั้งสองฝั่ง รูปแบบแยกเครื่องเป็นแผนติดตั้งที่ยังไม่ได้ทดสอบกับเซิร์ฟเวอร์จริง |

เซิร์ฟเวอร์ฝั่งบัญชีส่วนตัวออกแบบให้ฟังบน loopback หากต้องเปิดหน้า Log จากอีกเครื่อง ใช้ SSH port forwarding หรือช่องทาง admin ที่จำกัดสิทธิ์ หน้า Log และหน้า Agent แสดงประวัติและรับคำสั่งจัดการห้อง จึงควรเปิดให้ผู้ดูแลที่ได้รับอนุญาตเท่านั้น

### เปิด CEO FLOW ให้คนทั่วไปเช็กงาน

กำหนด `WORKSPACE_PORT=3037` ใน environment ของโปรเซสที่เริ่มบริการเพื่อเปิด HTTP listener แบบอ่านอย่างเดียวบน loopback แยกจากหลังบ้าน `3034` ตั้ง `WORKSPACE_PUBLIC_URL` ให้เป็น HTTPS origin ที่คนทั่วไปใช้ เช่น `https://tasks.example.com` แล้วตั้ง reverse proxy ของโดเมนนั้นไปที่ `127.0.0.1:3037` เก็บพอร์ตหลังบ้านไว้ในช่องทางผู้ดูแลตามด้านบน

หลังเริ่มระบบ บอร์ดปิดการเผยแพร่เป็นค่าเริ่มต้น ผู้ดูแลเปิดและตั้งชื่อบอร์ดจากหน้าตั้งค่า Agent แล้วเลือกเผยแพร่แต่ละงานหรือนัดในหน้าเลขา พอร์ต CEO FLOW อ่านได้เฉพาะชื่อบอร์ดและรหัสเปิดลิงก์ ชื่องาน สถานะ กำหนดส่ง ชื่อผู้มอบหมายหรือผู้รับผิดชอบเมื่อกรอกสำหรับเผยแพร่ และชื่อนัดกับเวลาเริ่มและจบ

## Windows เครื่องเดียว

1. เตรียม Node.js 24 x64 และ PowerShell 7 ติดตั้ง LINE Desktop แล้วล็อกอินในเซสชัน Windows ที่จะเปิด Watch
2. ติดตั้ง [bensonmaxai/line-desktop-mcp v3.3.9](https://github.com/bensonmaxai/line-desktop-mcp/releases/tag/v3.3.9) แยกจาก repo นี้ ตาม [คู่มือ runtime](https://github.com/bensonmaxai/line-desktop-mcp/blob/v3.3.9/docs/quickstart-windows.md) ต้องมี Python x64 พร้อม dependency ของ upstream และ SQLite3MC DLL รุ่นที่กำหนด
3. โคลน repo ไปยังไดเรกทอรีแอป แล้วเตรียมไดเรกทอรีข้อมูลถาวรนอก checkout ถ้าย้ายระบบเดิม ให้นำ `line-log.sqlite`, `line-desktop-rooms.json` และ `line-desktop-sender-aliases.json` ไปผ่านช่องทางส่วนตัว หยุดตัวเขียนฐานข้อมูลเดิมก่อนคัดลอกหรือใช้ SQLite online backup หากบริการยังเปิดอยู่
4. เปิด PowerShell ด้วยบัญชีเดียวกับ LINE Desktop ตรวจ `npm test` แล้วรันตัวเฝ้าบริการโดยใส่เส้นทางจริง

```powershell
.\run-line-agent.ps1 -McpDir 'C:\Tools\line-desktop-mcp' -Node 'node' -Python 'C:\Tools\line-desktop-mcp\.venv\Scripts\python.exe' -SqliteDll 'C:\Tools\sqlite3mc_x64.dll' -DataDir 'C:\ServiceData\line-webhook' -Port 3034
```

ตัวเฝ้าบริการเปิดเซิร์ฟเวอร์, Watch และตัวอ่านย้อนหลัง ใช้ secret ภายในร่วมกันและเก็บ Log โปรเซสใน `agent-runtime` ใต้ DataDir หากต้องการเริ่มหลังรีบูต ให้ Task Scheduler เรียกสคริปต์เมื่อบัญชี Windows นี้ล็อกอิน และกำหนดให้รันในเซสชันของผู้ใช้ที่มี LINE Desktop ตรวจทั้งพฤติกรรมหลังล็อกหน้าจอและหลังล็อกอินใหม่บนเครื่องปลายทาง

เมื่อต้องการเริ่มชุดใหม่จากข้อความใหม่เท่านั้น ให้ชี้ `-DataDir` ไปยังโฟลเดอร์ใหม่แล้วใช้ `-NewMessagesOnly` ตัวเลือกนี้ปิดตัวอ่านย้อนหลังและเก็บเวลาเริ่มรับไว้ใน `line-live-since.txt` เพื่อให้การรีสตาร์ตใช้เวลาเริ่มเดิม

ก่อนใช้ `-EnableSender` ตั้ง `LINE_AGENT_SEND_ROOM` เป็น JSON `{ "account": "<verified account reference>", "chat": "<verified chat reference>" }` ของห้องเดียวที่อนุญาต และระบุ `-CuaDriver` หรือตั้ง `LINE_MCP_CUA_DRIVER` ห้องอื่นยังเก็บ Log และทำร่างได้ตามสิทธิ์ของห้อง

สำหรับ LINE Desktop MCP `v3.3.9` บน Windows ให้ใช้ Git สร้างสำเนาที่รวมแพตช์ตัวส่งกับตัวอ่านสติกเกอร์ แล้วส่งพาธ `line-desktop-mcp-sender` เข้า `-McpDir`

```powershell
.\prepare-sticker-mcp.ps1 -Source 'C:\Tools\line-desktop-mcp' -Destination 'C:\Tools\line-desktop-mcp-sender' -WithWindowsSender
```

หากใช้ AutoHotkey v2 แบบพกพา ให้กำหนด `LINE_MCP_AUTOHOTKEY` เป็นพาธเต็มของ `AutoHotkey64.exe` เปิดกลุ่มที่อนุญาตใน LINE Desktop แล้วใช้ **Open in separate window** ครั้งแรกเพื่อให้ MCP ตรวจชื่อหน้าต่างตรงกับห้อง ระบบยังตรวจบัญชี ห้อง และข้อความในช่องเขียนก่อนกดส่ง หาก LINE ขึ้นหน้าไม่ได้หรือฐานข้อมูลยังกำกวม ตัวส่งจะหยุดและรายงานสถานะใน Log

เมื่อ MCP ยืนยันว่าหยุดก่อนกดส่งเพราะมีร่างของผู้ใช้หรือ LINE ยังไม่พร้อม ตัวส่งจะเก็บคำตอบไว้ในคิวเดิมและลองใหม่หลัง 30 วินาที หน้า Log แสดง **รอช่องพิมพ์ว่าง** หรือ **รอ LINE พร้อม** เมื่อพบผลส่งที่ไม่แน่ชัด ให้ตรวจสถานะใน LINE ก่อนจัดการคิวต่อ

ทดสอบบน Windows โดยเรียกตัวส่ง MCP โดยตรงหนึ่งครั้งในกลุ่มทดสอบที่อนุญาต MCP คืน `RECORDED_LOCAL` ซึ่งยืนยันว่าพบข้อความขาออกใหม่ใน LINE Desktop การส่งอัตโนมัติผ่าน OpenBot ควรตรวจด้วยแท็กใหม่หลังตั้งค่าบนเครื่องปลายทาง

ตัวเชื่อม OpenBot CLI รอคำตอบได้ 300 วินาทีโดยค่าเริ่มต้น ปรับ `OPENBOT_CLI_TIMEOUT_SEC` ได้ตั้งแต่ 10 ถึง 360 วินาที เปิดการใช้เครื่องมือด้วย `OPENBOT_CLI_ALLOW_TOOLS=1` เมื่อกำหนดสิทธิ์ไว้บน OpenBot Agent ของห้องแล้ว หากจะส่งไฟล์ ให้ตั้ง `LINE_AGENT_ATTACHMENT_DIR` เป็นโฟลเดอร์ภายในเครื่องที่แยกไว้สำหรับไฟล์ส่งออก โหมดนี้รับเฉพาะไฟล์ที่อยู่ในโฟลเดอร์ดังกล่าว และตัวส่งยังจำกัดห้องตาม `LINE_AGENT_SEND_ROOM` หากพบการส่งบางส่วนหรือยืนยันไฟล์ที่ส่งไม่ได้ ให้ตรวจใน LINE ก่อนลองใหม่

OpenBot CLI จำกัดคำขอรวมที่ 24,000 ไบต์ UTF-8 คงคำถามปัจจุบันและเลือกประวัติล่าสุดได้สูงสุด 4 รอบพร้อมเอกสารอ้างอิงภายในงบนี้ ประวัติที่เก็บไว้ใน Log ยังเรียกดูได้ตามเดิม

## ตั้งค่า LINE Desktop MCP

เปิด **ตั้งค่า MCP** ที่ `/mcp/config` บนพอร์ตหลังบ้านเพื่อดูรุ่นและพาธที่โปรเซสปัจจุบันใช้อยู่ พาธที่แก้ไขครอบคลุมโฟลเดอร์ MCP, Node.js สำหรับ MCP, Python, SQLite3MC DLL, CUA driver และ AutoHotkey

ปุ่ม **ตรวจพาธและบันทึก** ตรวจไฟล์และรุ่น MCP แล้วบันทึก `mcp-config.json` ในไดเรกทอรีข้อมูลของบริการ เมื่อเริ่ม `run-line-agent.ps1` ใหม่ทั้งชุดด้วย `-DataDir` เดิม ตัวรันจะอ่านและตรวจค่าที่บันทึกก่อนเปิด Webhook และ Watch หากต้องย้อนใช้ค่าจากคำสั่งเริ่มบริการเดิม ให้เพิ่ม `-IgnoreSavedMcpConfig` ในการเปิดตัวรันรอบนั้น

## เชื่อม OpenBot ในโหมดร่าง

1. ใน OpenBot เปิด **Permissions → Local scripts** สำหรับ Agent ที่จะใช้ แล้วตรวจด้วย CLI จากบัญชี Windows เดียวกัน

```powershell
$env:OPENBOT_CLI_PATH = Join-Path $env:LOCALAPPDATA 'Programs\OpenBot\resources\cli\openbot-cli.mjs'
node $env:OPENBOT_CLI_PATH list
```

2. เรียก `GET /rooms` ผ่าน localhost เพื่ออ่าน `account` และ `chatRef` ของห้องที่ผู้ดูแลเลือก แล้วตั้ง `OPENBOT_AGENT_BINDINGS` ก่อนเริ่มตัวเฝ้าบริการ ตัวอย่างต่อไปนี้เป็นค่าตัวอย่าง ต้องเปลี่ยนเป็นรหัสจริงบนเครื่องปลายทาง

```powershell
$env:OPENBOT_AGENT_BINDINGS = @'
[
  {
    "account": "sender:aaaaaaaaaaaaaaaaaaaaaaaa",
    "chat": "chat:bbbbbbbbbbbbbbbbbbbbbbbb",
    "agent": "agent-id-from-openbot-cli-list"
  }
]
'@
```

3. เปิด [หน้าตั้งค่า Agent](http://127.0.0.1:3034/agent/settings) เลือกห้องที่เปิด Watch แล้วเลือก OpenBot, **ทำร่าง**, และตัวเรียก `@Ai+m` ทดสอบด้วยข้อความสมมติ ผู้ให้บริการแสดงพร้อมเมื่อ CLI และช่องทาง local automation ใช้ได้ ถ้าไม่ได้ใช้ OpenBot เลือกปลายทาง HTTP จาก [AGENT.md](AGENT.md) เช่น n8n หรือ Dify และเก็บ credential ใน environment ของบริการ

การสนทนาใน OpenBot เป็นของแต่ละ Agent จึงใช้ Agent คนละตัวต่อห้องจริง ลิงก์แชร์เทมเพลตของ OpenBot ใช้เพิ่ม Agent ส่วน runtime ใช้ ID จาก `openbot-cli list` โดยตรง

## ตัวเลือกแยก Windows กับ Linux

บน Linux ให้ Node.js 24 รัน `node server.mjs` ด้วย `MODE=mock`, `PORT=3034`, `LINE_DESKTOP_BRIDGE_SECRET` และพาธสัมบูรณ์ `LINE_DESKTOP_INBOX_FILE`, `LINE_DESKTOP_ROOMS_FILE`, `LINE_DESKTOP_SENDERS_FILE` ที่เป็นของ service user ให้สิทธิ์อ่านเขียนเฉพาะบริการนั้น ตั้งค่า AI แบบ HTTP ด้วย environment ของบริการ และตั้ง `LINE_AGENT_ALLOW_SEND=0` ระหว่างทดสอบ

บน Windows ที่ล็อกอิน LINE ให้สร้าง SSH tunnel ไปยังเซิร์ฟเวอร์ที่เชื่อถือได้

```powershell
ssh -N -L 13034:127.0.0.1:3034 user@your-server
```

ใน PowerShell อีกหน้าตั้ง `PORT=13034`, ตั้งค่า `LINE_MCP_DIR`, `LINE_MCP_NODE`, `LINE_MCP_PYTHON`, `LINE_MCP_SQLITE3MC_DLL` ของ Windows และตั้ง `LINE_DESKTOP_BRIDGE_SECRET` ให้ตรงกับฝั่งเซิร์ฟเวอร์จาก secret store แล้วรัน `node desktop-bridge.mjs --manage` กับ `--backfill` แยกโปรเซส UI ผ่าน tunnel เปิดที่ `http://127.0.0.1:13034/` ตัวเชื่อม OpenBot แบบ CLI ทำงานบนโฮสต์ที่มี OpenBot และเซสชัน Local scripts หาก Webhook อยู่คนละเครื่อง ให้ใช้ HTTP adapter ที่มีการรับรองตัวตนหรือเลือก n8n/Dify

## เกณฑ์ตรวจรับและอัปเดต

- `npm test` ผ่านทั้งชุด และ `GET /health` ตอบกลับ
- หน้า `/chats` มี heartbeat ของตัวอ่านและเห็นห้องทดสอบเข้า Log สถานะพร้อมใช้ของ AI ตรวจแยกที่ `/agent`
- ทดสอบด้วยเรื่องสมมติจากสองห้อง ตรวจว่าความจำไม่ปะปน เอกสารค้นได้ตามห้อง และเครื่องมืออ่านข้อมูลคืนค่าไปยังร่าง
- ทดสอบรีสตาร์ตและตรวจว่า Inbox, ร่าง, และคิวค้างยังอยู่ ฝั่งส่งจริงปิดตั้งแต่เริ่มและเปิดเฉพาะเมื่อผู้ดูแลเลือกห้องและอนุญาต
- สำรองไดเรกทอรีข้อมูลก่อนย้ายรุ่น จด commit ที่ใช้อยู่ และย้อนทั้งโค้ดกับ snapshot ที่เข้ากันได้หากมีปัญหา

Watch อ่านแชตจากข้อมูลที่ LINE Desktop มี จึงอาจพลาดข้อความช่วงเครื่องหลับ แคชไม่มีข้อมูล หรือมีเหตุการณ์เกินขีดจำกัดการอ่านรายรอบ ตรวจจำนวนข้อความกับ LINE จริงก่อนใช้เป็นระบบตอบต่อเนื่อง

