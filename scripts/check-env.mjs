import { readRuntimeEnv } from '../src/runtime-env.mjs';

try {
  const { warnings } = readRuntimeEnv();
  for (const warning of warnings) console.warn(warning);
  console.log('Runtime environment is valid');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
