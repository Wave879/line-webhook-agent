import { pathToFileURL } from 'node:url';
import { runServer } from './src/server.mjs';

export * from './src/server.mjs';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runServer();
