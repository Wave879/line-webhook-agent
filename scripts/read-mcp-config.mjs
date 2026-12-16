import { readFile } from 'node:fs/promises';
import { McpConfigError, validateMcpConfig } from '../src/line/mcp-config.mjs';

try {
  const [path, sender] = process.argv.slice(2);
  const config = await validateMcpConfig(JSON.parse(await readFile(path, 'utf8')), sender === '1');
  console.log(JSON.stringify(config));
} catch (error) {
  console.error(error instanceof McpConfigError ? error.message : 'Could not read the saved MCP configuration.');
  process.exitCode = 1;
}
