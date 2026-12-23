import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SYSTEM_KINDS } from '../../engine';
import { ProjectKindRegistry } from '../kinds';

function writeKind(root: string, type: string, ui?: Record<string, unknown>): void {
  const dir = path.join(root, 'kinds', type);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'kind.json'),
    JSON.stringify({
      type,
      version: 1,
      label: type,
      role: 'compute',
      inputs: [{ id: 'in', type: 'text' }],
      output: 'text',
      defaultData: {},
      ...(ui ? { ui } : {}),
    }),
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'compute.ts'), 'export default function compute(_data: unknown, inputs: unknown[]) { return inputs[0]; }', 'utf8');
}

test('project kind ui.height accepts auto and pixel values, and rejects invalid values', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-kind-height-'));
  const cache = path.join(root, '.cache');
  try {
    writeKind(root, 'heightAuto', { height: 'auto' });
    writeKind(root, 'heightCustom', { height: 240 });
    writeKind(root, 'heightDefault');
    const registry = new ProjectKindRegistry(cache);
    const reserved = new Set(SYSTEM_KINDS.map((kind) => kind.type));
    const snapshot = await registry.reload(root, reserved);
    assert.deepEqual(snapshot.errors, []);
    assert.equal(registry.find('heightAuto')?.spec.ui?.height, 'auto');
    assert.equal(registry.find('heightCustom')?.spec.ui?.height, 240);
    assert.equal(registry.find('heightDefault')?.spec.ui?.height, undefined);

    writeKind(root, 'heightInvalid', { height: 'tall' });
    writeKind(root, 'heightTooHigh', { height: 961 });
    const invalid = await registry.reload(root, reserved);
    assert.equal(invalid.errors.length, 2);
    for (const error of invalid.errors) {
      assert.equal(error.code, 'kind.invalid');
      assert.match(error.message, /ui\.height/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
