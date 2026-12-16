import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createWebhookServer } from '../server.mjs';

test('MCP config exposes only runtime paths, rejects cross-origin writes, and stages changes', async () => {
  const directory = await mkdtemp(join(process.cwd(), 'mcp-config-test-'));
  let server;
  try {
    const root = join(directory, 'mcp');
    const executable = join(directory, 'fixture.exe');
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'package.json'), '{"version":"3.3.9"}');
    await writeFile(join(root, 'src', 'server.js'), '');
    await writeFile(executable, '');
    const current = {
      LINE_MCP_DIR: root, LINE_MCP_NODE: process.execPath, LINE_MCP_PYTHON: executable,
      LINE_MCP_SQLITE3MC_DLL: executable, LINE_MCP_CUA_DRIVER: '', LINE_MCP_AUTOHOTKEY: '',
    };
    const file = join(directory, 'mcp-config.json');
    server = createWebhookServer({ desktopSecret: 'test-only', inboxFile: join(directory, 'events.sqlite'),
      mcpEnv: { ...current, LINE_DESKTOP_BRIDGE_SECRET: 'keep-private' } });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = origin + '/api/mcp/config';
    const update = (payload, from) => fetch(url, { method: 'POST',
      headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const initial = await (await fetch(url)).json();
    assert.deepEqual(initial.current, current);
    assert.equal(initial.version, '3.3.9');
    assert.equal(initial.pending, false);
    assert.equal(initial.saved, null);
    assert.equal((await update(current, 'https://test.invalid')).status, 403);
    if (process.platform === 'win32') {
      assert.equal((await update({ ...current, LINE_MCP_NODE: 'relative.exe' }, origin)).status, 400);
      assert.equal((await update({ ...current, LINE_DESKTOP_BRIDGE_SECRET: 'keep-private' }, origin)).status, 400);
      const next = { ...current, LINE_MCP_AUTOHOTKEY: executable };
      const reply = await update(next, origin);
      assert.equal(reply.status, 200);
      const pending = await reply.json();
      assert.equal(pending.pending, true);
      assert.deepEqual(pending.current, current);
      assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), next);
      assert.deepEqual((await (await fetch(url)).json()).saved, next);
      const reverted = await update(current, origin);
      assert.equal((await reverted.json()).pending, false);
    } else {
      assert.equal((await update(current, origin)).status, 409);
    }
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
