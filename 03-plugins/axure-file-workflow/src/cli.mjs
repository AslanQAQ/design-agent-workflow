import fs from 'node:fs';
import { createDispatcher } from './tools.mjs';
try {
  const [tool = 'get_workflow', argsFile] = process.argv.slice(2);
  const input = argsFile ? JSON.parse(fs.readFileSync(argsFile, 'utf8')) : {};
  const result = createDispatcher()(tool, input);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
