import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSecrets, privateFile } from '../scripts/check-secrets.ts';

// Built at run time so this file does not trip the check itself.
const fake = (prefix: string): string => prefix + 'a1B2'.repeat(12);

test('finds each kind of key and leaves ordinary code alone', () => {
  for (const p of ['EAA', 'IGAA', 'GOCSPX-', 'AIza', '1//0', 'ya29.', 'ghp_', 'sk-']) assert.equal(findSecrets(`x = "${fake(p)}"`).length, 1, p);
  assert.deepEqual(findSecrets("if (!token.startsWith('EAA')) return process.env.GOOGLE_CLIENT_SECRET;"), []);
});

test('finds a key in use whatever its shape, and reports only its name', () => {
  assert.deepEqual(findSecrets('key: zq9-plain-looking', new Map([['your KEY', 'zq9-plain-looking']])), ['your KEY']);
});

test('private files are refused, the example is not', () => {
  for (const f of ['.env', '.env.local', 'data/channels.db', 'x/server.log', 'a.db-wal', 'k.pem']) assert.equal(privateFile(f), true, f);
  for (const f of ['.env.example', 'server/env.ts', 'server/db.ts', 'package.json']) assert.equal(privateFile(f), false, f);
});
