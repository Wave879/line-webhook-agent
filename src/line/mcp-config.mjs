import { randomUUID } from 'node:crypto';
import { readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

export const desktopMcpVersion = '3.3.9';
export const mcpConfigFilename = 'mcp-config.json';
const fields = [
  ['LINE_MCP_DIR', 'โฟลเดอร์ LINE Desktop MCP', 'directory'],
  ['LINE_MCP_NODE', 'ไฟล์ Node.js สำหรับ MCP', 'file'],
  ['LINE_MCP_PYTHON', 'ไฟล์ Python', 'file'],
  ['LINE_MCP_SQLITE3MC_DLL', 'ไฟล์ SQLite3MC DLL', 'file'],
  ['LINE_MCP_CUA_DRIVER', 'ไฟล์ CUA driver', 'file', true],
  ['LINE_MCP_AUTOHOTKEY', 'ไฟล์ AutoHotkey', 'file', true],
];

export class McpConfigError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

export function readDesktopMcpPackage(directory) {
  return readFile(join(directory, 'package.json'), 'utf8').then(JSON.parse);
}

function localPath(value) {
  if (!isAbsolute(value) || /[\u0000-\u001f]/u.test(value)) return false;
  return process.platform === 'win32' ? /^[a-z]:[\\/][^:]+$/iu.test(value) : !value.startsWith('//');
}

async function validatePath(value, label, kind) {
  if (!localPath(value)) throw new McpConfigError(`${label} ต้องเป็นพาธเต็มบนเครื่องนี้`);
  const canonical = await realpath(value).catch(() => null);
  const info = canonical && localPath(canonical) ? await stat(canonical).catch(() => null) : null;
  if (!(kind === 'directory' ? info?.isDirectory() : info?.isFile())) {
    throw new McpConfigError(`ตรวจไม่พบ${label}ตามพาธที่ระบุ`);
  }
}

export async function validateMcpConfig(data, allowSend) {
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).length !== fields.length || !fields.every(([key]) => Object.hasOwn(data, key))) {
    throw new McpConfigError('ข้อมูลตั้งค่า MCP ไม่ครบหรือมีช่องที่ไม่รองรับ');
  }
  const config = {};
  for (const [key, label, kind, optional] of fields) {
    if (typeof data[key] !== 'string' || data[key].length > 2000) {
      throw new McpConfigError(`${label} มีรูปแบบไม่ถูกต้อง`);
    }
    const value = data[key].trim();
    config[key] = value;
    if (!value && optional && !(allowSend && key === 'LINE_MCP_CUA_DRIVER')) continue;
    await validatePath(value, label, kind);
  }
  const root = config.LINE_MCP_DIR;
  await validatePath(join(root, 'package.json'), 'ไฟล์ package.json ของ MCP', 'file');
  const info = await readDesktopMcpPackage(root).catch(() => null);
  if (info?.version !== desktopMcpVersion) {
    throw new McpConfigError(`โฟลเดอร์นี้ต้องมี LINE Desktop MCP รุ่น ${desktopMcpVersion}`);
  }
  await validatePath(join(root, 'src', 'server.js'), 'ไฟล์เริ่ม MCP (src/server.js)', 'file');
  return config;
}

export function createMcpConfig({ env, inboxFile, allowSend }) {
  const file = inboxFile ? join(dirname(inboxFile), mcpConfigFilename) : null;
  const current = Object.fromEntries(fields.map(([key]) => [key, env[key] || (key === 'LINE_MCP_NODE' ? process.execPath : '')]));
  const editable = !!file && process.platform === 'win32' && !!current.LINE_MCP_DIR;
  const status = async () => {
    let saved = null;
    let savedError = false;
    if (file) {
      try {
        const data = JSON.parse(await readFile(file, 'utf8'));
        if (Object.keys(data).length !== fields.length || !fields.every(([key]) => typeof data[key] === 'string')) {
          throw new Error('Invalid stored MCP config');
        }
        saved = Object.fromEntries(fields.map(([key]) => [key, data[key]]));
      } catch (error) {
        savedError = error.code !== 'ENOENT';
      }
    }
    const info = current.LINE_MCP_DIR ? await readDesktopMcpPackage(current.LINE_MCP_DIR).catch(() => null) : null;
    return { current, saved, savedError, editable, allowSend, version: info?.version ?? null,
      expectedVersion: desktopMcpVersion, transport: 'stdio', pending: !!saved && fields.some(([key]) => saved[key] !== current[key]) };
  };
  return {
    status,
    async save(data) {
      const config = await validateMcpConfig(data, allowSend);
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true });
      }
      return status();
    },
    editable,
  };
}
