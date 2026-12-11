import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';

const resources = [];

async function startWallet(directory = mkdtempSync(join(tmpdir(), 'wallet-test-'))) {
  const db = openDatabase(join(directory, 'test.db'));
  const server = createApp(db).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  resources.push({ directory, db, server });
  return { baseUrl, directory, db, server };
}

async function stopWallet(wallet) {
  const index = resources.findIndex((resource) => resource.server === wallet.server);
  if (index !== -1) resources.splice(index, 1);
  await new Promise((resolve) => wallet.server.close(resolve));
  wallet.db.close();
}

afterEach(async () => {
  for (const resource of resources.splice(0)) {
    await new Promise((resolve) => resource.server.close(resolve));
    resource.db.close();
    rmSync(resource.directory, { recursive: true, force: true });
  }
});

async function post(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function createAccount(baseUrl) {
  const response = await post(`${baseUrl}/accounts`);
  assert.equal(response.status, 201);
  return response.json();
}

test('successful transfer updates both balances', async () => {
  const { baseUrl } = await startWallet();
  const from = await createAccount(baseUrl);
  const to = await createAccount(baseUrl);
  await post(`${baseUrl}/accounts/${from.id}/deposits`, { amount: 500 });

  const transfer = await post(`${baseUrl}/transfers`, {
    fromAccountId: from.id,
    toAccountId: to.id,
    amount: 175,
  });

  assert.equal(transfer.status, 201);
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${from.id}`)).json(), { id: from.id, balance: 325 });
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${to.id}`)).json(), { id: to.id, balance: 175 });
});

test('refused transfer leaves both balances unchanged', async () => {
  const { baseUrl } = await startWallet();
  const from = await createAccount(baseUrl);
  const to = await createAccount(baseUrl);
  await post(`${baseUrl}/accounts/${from.id}/deposits`, { amount: 80 });

  const transfer = await post(`${baseUrl}/transfers`, {
    fromAccountId: from.id,
    toAccountId: to.id,
    amount: 100,
  });

  assert.equal(transfer.status, 422);
  assert.deepEqual(await transfer.json(), { error: { code: 'INSUFFICIENT_FUNDS', message: 'Insufficient funds' } });
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${from.id}`)).json(), { id: from.id, balance: 80 });
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${to.id}`)).json(), { id: to.id, balance: 0 });
});

test('balances survive closing and reopening the server and database', async () => {
  const firstRun = await startWallet();
  const account = await createAccount(firstRun.baseUrl);
  await post(`${firstRun.baseUrl}/accounts/${account.id}/deposits`, { amount: 825 });
  await stopWallet(firstRun);

  const secondRun = await startWallet(firstRun.directory);
  const response = await fetch(`${secondRun.baseUrl}/accounts/${account.id}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: account.id, balance: 825 });
});

test('invalid amounts and account references return the documented errors', async () => {
  const { baseUrl } = await startWallet();
  const from = await createAccount(baseUrl);
  const to = await createAccount(baseUrl);

  for (const amount of [0, -1, 1.5, '100', Number.MAX_SAFE_INTEGER + 1]) {
    const response = await post(`${baseUrl}/accounts/${from.id}/deposits`, { amount });
    assert.equal(response.status, 400, `amount ${String(amount)} should be rejected`);
    assert.equal((await response.json()).error.code, 'INVALID_REQUEST');
  }

  const unknown = await post(`${baseUrl}/accounts/unknown/deposits`, { amount: 10 });
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error.code, 'ACCOUNT_NOT_FOUND');

  const sameAccount = await post(`${baseUrl}/transfers`, {
    fromAccountId: from.id,
    toAccountId: from.id,
    amount: 10,
  });
  assert.equal(sameAccount.status, 400);
  assert.equal((await sameAccount.json()).error.code, 'SAME_ACCOUNT');
  assert.deepEqual(await (await fetch(`${baseUrl}/accounts/${to.id}`)).json(), { id: to.id, balance: 0 });
});
