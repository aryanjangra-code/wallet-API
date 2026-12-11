import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';

const resources = [];

async function startWallet() {
  const directory = mkdtempSync(join(tmpdir(), 'wallet-idempotency-'));
  const db = openDatabase(join(directory, 'test.db'));
  const server = createApp(db).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  resources.push({ directory, db, server });
  return { baseUrl };
}

afterEach(async () => {
  for (const resource of resources.splice(0)) {
    await new Promise((resolve) => resource.server.close(resolve));
    resource.db.close();
    rmSync(resource.directory, { recursive: true, force: true });
  }
});

async function post(baseUrl, path, body, key) {
  const headers = { 'content-type': 'application/json' };
  if (key !== undefined) headers['Idempotency-Key'] = key;
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function createAccount(baseUrl, key) {
  const response = await post(baseUrl, '/accounts', undefined, key);
  assert.equal(response.status, 201);
  return response.json();
}

test('replaying a deposit with the same key moves money once', async () => {
  const { baseUrl } = await startWallet();
  const account = await createAccount(baseUrl);
  const first = await post(baseUrl, `/accounts/${account.id}/deposits`, { amount: 350 }, 'deposit-1');
  const replay = await post(baseUrl, `/accounts/${account.id}/deposits`, { amount: 350 }, 'deposit-1');

  assert.equal(first.status, 201);
  assert.deepEqual(await replay.json(), await first.json());
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${account.id}`)).json(), { id: account.id, balance: 350 });
});

test('reusing a key with a different body is rejected', async () => {
  const { baseUrl } = await startWallet();
  const account = await createAccount(baseUrl);
  await post(baseUrl, `/accounts/${account.id}/deposits`, { amount: 350 }, 'deposit-2');
  const response = await post(baseUrl, `/accounts/${account.id}/deposits`, { amount: 351 }, 'deposit-2');

  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${account.id}`)).json(), { id: account.id, balance: 350 });
});

test('a refused transfer stays refused after the account is funded', async () => {
  const { baseUrl } = await startWallet();
  const from = await createAccount(baseUrl);
  const to = await createAccount(baseUrl);
  const body = { fromAccountId: from.id, toAccountId: to.id, amount: 200 };
  const first = await post(baseUrl, '/transfers', body, 'transfer-refused');
  assert.equal(first.status, 422);
  assert.equal((await first.json()).error.code, 'INSUFFICIENT_FUNDS');

  await post(baseUrl, `/accounts/${from.id}/deposits`, { amount: 500 });
  const replay = await post(baseUrl, '/transfers', body, 'transfer-refused');

  assert.equal(replay.status, 422);
  assert.equal((await replay.json()).error.code, 'INSUFFICIENT_FUNDS');
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${from.id}`)).json(), { id: from.id, balance: 500 });
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${to.id}`)).json(), { id: to.id, balance: 0 });
});
