import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db.js';

const serverFile = fileURLToPath(new URL('../src/server.js', import.meta.url));
const processes = [];
let directory;

function startServer(dbPath) {
  const child = spawn(process.execPath, [serverFile], {
    env: { ...process.env, DB_PATH: dbPath, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  processes.push(child);

  return new Promise((resolve, reject) => {
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/listening on port (\d+)/);
      if (match) resolve({ child, baseUrl: `http://127.0.0.1:${match[1]}` });
    });
    child.stderr.on('data', (chunk) => { errors += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (!output.includes('listening on port')) reject(new Error(`Server exited with ${code}: ${errors}`));
    });
  });
}

afterEach(async () => {
  await Promise.all(processes.splice(0).map((child) => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    child.kill('SIGTERM');
  })));
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

async function post(baseUrl, path, body, key) {
  const headers = { 'content-type': 'application/json' };
  if (key) headers['Idempotency-Key'] = key;
  return fetch(`${baseUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

async function readBalance(baseUrl, id) {
  const response = await fetch(`${baseUrl}/accounts/${id}`);
  assert.equal(response.status, 200);
  return response.json();
}

test('two server processes preserve the ledger under concurrent transfers', async () => {
  directory = mkdtempSync(join(tmpdir(), 'wallet-concurrency-'));
  const dbPath = join(directory, 'wallet.db');
  const first = await startServer(dbPath);
  const second = await startServer(dbPath);
  const urls = [first.baseUrl, second.baseUrl];

  const accounts = [];
  for (let i = 0; i < 6; i += 1) {
    const response = await post(urls[i % 2], '/accounts', {});
    assert.equal(response.status, 201);
    accounts.push(await response.json());
  }
  const depositAmounts = [1000, 1000, 1000, 1000, 1000, 0];
  for (let i = 0; i < 5; i += 1) {
    const response = await post(urls[i % 2], `/accounts/${accounts[i].id}/deposits`, { amount: depositAmounts[i] });
    assert.equal(response.status, 201);
  }

  const requests = [];
  for (let i = 0; i < 250; i += 1) {
    const fromIndex = Math.floor(Math.random() * 5);
    let toIndex = Math.floor(Math.random() * 6);
    while (toIndex === fromIndex) toIndex = Math.floor(Math.random() * 6);
    requests.push({
      url: urls[i % 2],
      fromAccountId: accounts[fromIndex].id,
      toAccountId: accounts[toIndex].id,
      amount: 1 + Math.floor(Math.random() * 1500),
    });
  }
  for (let i = 0; i < 50; i += 1) {
    requests.push({
      url: urls[i % 2],
      fromAccountId: accounts[5].id,
      toAccountId: accounts[i % 5].id,
      amount: 1 + Math.floor(Math.random() * 1500),
    });
  }

  const responses = await Promise.all(requests.map(({ url, ...body }) => post(url, '/transfers', body)));
  let successes = 0;
  let refusals = 0;
  for (const response of responses) {
    assert.notEqual(response.status, 500);
    assert.ok(response.status === 201 || response.status === 422, `unexpected status ${response.status}`);
    if (response.status === 201) successes += 1;
    else refusals += 1;
  }
  assert.ok(refusals >= 50, `expected at least 50 refusals, got ${refusals}`);

  const db = openDatabase(dbPath);
  try {
    const balances = db.prepare('SELECT id, balance FROM accounts').all();
    assert.ok(balances.every((account) => account.balance >= 0));
    assert.equal(balances.reduce((sum, account) => sum + account.balance, 0), 5000);

    for (const account of balances) {
      const credits = db.prepare('SELECT COALESCE(SUM(amount), 0) AS amount FROM transactions WHERE to_account = ?')
        .get(account.id).amount;
      const debits = db.prepare('SELECT COALESCE(SUM(amount), 0) AS amount FROM transactions WHERE from_account = ?')
        .get(account.id).amount;
      assert.equal(account.balance, credits - debits, `ledger mismatch for ${account.id}`);
    }
    const ledgerTransfers = db.prepare("SELECT COUNT(*) AS count FROM transactions WHERE type = 'transfer'").get().count;
    assert.equal(successes, ledgerTransfers);

    const before = ledgerTransfers;
    const fundSource = await post(first.baseUrl, `/accounts/${accounts[0].id}/deposits`, { amount: 1 });
    assert.equal(fundSource.status, 201);
    const keyBody = {
      fromAccountId: accounts[0].id,
      toAccountId: accounts[1].id,
      amount: 1,
    };
    const [firstReplay, secondReplay] = await Promise.all([
      post(first.baseUrl, '/transfers', keyBody, 'shared-process-key'),
      post(second.baseUrl, '/transfers', keyBody, 'shared-process-key'),
    ]);
    assert.equal(firstReplay.status, 201);
    assert.equal(secondReplay.status, 201);
    assert.deepEqual(await firstReplay.json(), await secondReplay.json());
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM transactions WHERE type = 'transfer'").get().count, before + 1);
  } finally {
    db.close();
  }

  for (let i = 0; i < accounts.length; i += 1) {
    const fromApi = await readBalance(urls[i % 2], accounts[i].id);
    const freshDb = openDatabase(dbPath);
    try {
      const fromDatabase = freshDb.prepare('SELECT balance FROM accounts WHERE id = ?').get(accounts[i].id);
      assert.equal(fromApi.balance, fromDatabase.balance);
    } finally {
      freshDb.close();
    }
  }
});
