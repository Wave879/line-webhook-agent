import { statSync } from 'node:fs';

export function readRuntimeEnv(env = process.env) {
  const mode = env.MODE || 'mock';
  if (!['mock','line','line-profile'].includes(mode)) throw new Error('MODE is invalid');
  if (mode!=='mock' && (!env.LINE_CHANNEL_SECRET || !env.LINE_CHANNEL_ACCESS_TOKEN)) {
    throw new Error('MODE requires LINE_CHANNEL_SECRET and LINE_CHANNEL_ACCESS_TOKEN');
  }
  function port(name,value,min) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed<min || parsed>65535) throw new Error(`${name} is not a valid port`);
    return parsed;
  }
  const serverPort = port('PORT',env.PORT || (mode==='line-profile' ? 3035 : 3000),0);
  const workspacePort = env.WORKSPACE_PORT ? port('WORKSPACE_PORT',env.WORKSPACE_PORT,1) : null;
  if (workspacePort!==null && (mode!=='mock'||!env.LINE_DESKTOP_BRIDGE_SECRET||workspacePort===serverPort)) {
    throw new Error('WORKSPACE_PORT requires desktop mode and a different PORT');
  }
  for (const name of ['LINE_AGENT_ALLOW_SEND','OPENBOT_CLI_ALLOW_TOOLS']) {
    if (env[name]!==undefined && !['','0','1'].includes(env[name])) throw new Error(`${name} must be 0 or 1`);
  }
  const allowSend = env.LINE_AGENT_ALLOW_SEND==='1';
  const validScope = value => /^sender:[a-f0-9]{24}$/u.test(value?.account??'') && /^chat:[a-f0-9]{24}$/u.test(value?.chat??'');
  let sendScope;
  if (env.LINE_AGENT_SEND_ROOM) {
    try { sendScope = JSON.parse(env.LINE_AGENT_SEND_ROOM); }
    catch { throw new Error('LINE_AGENT_SEND_ROOM must be valid JSON'); }
    if (!validScope(sendScope)) throw new Error('LINE_AGENT_SEND_ROOM requires verified account and chat references');
  }
  if (allowSend && !sendScope) throw new Error('LINE_AGENT_SEND_ROOM is required when enabling the desktop sender');

  const paths = { LINE_MCP_DIR:'directory', LINE_MCP_PYTHON:'file', LINE_MCP_SQLITE3MC_DLL:'file',
    LINE_MCP_CUA_DRIVER:'file', LINE_MCP_AUTOHOTKEY:'file', OPENBOT_CLI_PATH:'file', LINE_AGENT_ATTACHMENT_DIR:'directory' };
  for (const [name,kind] of Object.entries(paths)) {
    if (!env[name]) continue;
    const info = statSync(env[name],{throwIfNoEntry:false});
    if (!info || (kind==='file' ? !info.isFile() : !info.isDirectory())) throw new Error(`${name} must point to an existing ${kind}`);
  }
  const seconds = Number(env.OPENBOT_CLI_TIMEOUT_SEC || 300);
  if (!Number.isInteger(seconds) || seconds<10 || seconds>360) throw new Error('OPENBOT_CLI_TIMEOUT_SEC must be an integer from 10 to 360');

  let bindings = [];
  if (env.OPENBOT_AGENT_BINDINGS) {
    try { bindings = JSON.parse(env.OPENBOT_AGENT_BINDINGS); }
    catch { throw new Error('OPENBOT_AGENT_BINDINGS must be valid JSON'); }
    if (!Array.isArray(bindings) || !bindings.every(value=>validScope(value)&&typeof value.agent==='string'&&value.agent.trim())) {
      throw new Error('OPENBOT_AGENT_BINDINGS requires account, chat and agent for each room');
    }
    const rooms = new Set(bindings.map(value=>JSON.stringify([value.account,value.chat])));
    const agents = new Set(bindings.map(value=>value.agent.trim()));
    if (rooms.size!==bindings.length || agents.size!==bindings.length) throw new Error('OPENBOT_AGENT_BINDINGS requires unique rooms and dedicated agents');
  }
  const warnings = [];
  if (allowSend && env.OPENBOT_CLI_PATH && !env.OPENBOT_AGENT_URL &&
      !bindings.some(binding=>binding.account===sendScope.account&&binding.chat===sendScope.chat)) {
    warnings.push('OPENBOT_AGENT_BINDINGS has no matching binding for LINE_AGENT_SEND_ROOM');
  }
  return {mode,port:serverPort,workspacePort,allowSend,sendScope,warnings};
}
