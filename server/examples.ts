import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Example projects ship with the app. Each folder under examples/ is a project folder whose main graph is the entry.
const EXAMPLES_DIR = fileURLToPath(new URL('../examples', import.meta.url));
const MAIN_GRAPH = 'main.wg.json';
const EXAMPLE_NAME = /^[\w-]+$/;

// The folder of a shipped example. Only a plain folder name is accepted, so the name cannot reach outside examples/.
export function examplePath(name: string): string {
  if (!EXAMPLE_NAME.test(name)) throw new Error(`不是示例名：${name}`);
  const dir = path.join(EXAMPLES_DIR, name);
  if (!fs.existsSync(path.join(dir, MAIN_GRAPH))) throw new Error(`没有示例：${name}`);
  return dir;
}
