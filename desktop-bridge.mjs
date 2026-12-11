import { pathToFileURL } from 'node:url';
import { runDesktopBridge } from './src/line/desktop-bridge.mjs';

export * from './src/line/desktop-bridge.mjs';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDesktopBridge().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
