import { randomUUID } from 'node:crypto';

export class WalletError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function requireAccount(db, id) {
  const account = db.prepare('SELECT id, balance FROM accounts WHERE id = ?').get(id);
  if (!account) throw new WalletError('ACCOUNT_NOT_FOUND', 'Account not found', 404);
  return account;
}

function validAmount(amount) {
  return Number.isSafeInteger(amount) && amount > 0;
}

export function createAccount(db) {
  const id = randomUUID();
  db.prepare('INSERT INTO accounts (id) VALUES (?)').run(id);
  return { id, balance: 0 };
}

export function getBalance(db, id) {
  return requireAccount(db, id);
}

export function deposit(db, accountId, amount) {
  if (!validAmount(amount)) throw new WalletError('INVALID_REQUEST', 'Amount must be a positive safe integer in paise', 400);

  return db.transaction(() => {
    const account = requireAccount(db, accountId);
    if (account.balance + amount > Number.MAX_SAFE_INTEGER) {
      throw new WalletError('BALANCE_LIMIT_EXCEEDED', 'Account balance limit would be exceeded', 422);
    }
    db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(amount, accountId);
    const transactionId = randomUUID();
    db.prepare(`INSERT INTO transactions (id, type, from_account, to_account, amount)
      VALUES (?, 'deposit', NULL, ?, ?)`).run(transactionId, accountId, amount);
    return { transactionId, accountId, balance: account.balance + amount };
  }).immediate();
}

export function transfer(db, fromAccountId, toAccountId, amount) {
  if (!validAmount(amount)) throw new WalletError('INVALID_REQUEST', 'Amount must be a positive safe integer in paise', 400);
  if (fromAccountId === toAccountId) throw new WalletError('SAME_ACCOUNT', 'Transfer accounts must be different', 400);

  return db.transaction(() => {
    const from = requireAccount(db, fromAccountId);
    const to = requireAccount(db, toAccountId);
    if (to.balance + amount > Number.MAX_SAFE_INTEGER) {
      throw new WalletError('BALANCE_LIMIT_EXCEEDED', 'Account balance limit would be exceeded', 422);
    }
    const debit = db.prepare('UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?')
      .run(amount, fromAccountId, amount);
    if (debit.changes !== 1) throw new WalletError('INSUFFICIENT_FUNDS', 'Insufficient funds', 422);
    db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(amount, toAccountId);
    const transactionId = randomUUID();
    db.prepare(`INSERT INTO transactions (id, type, from_account, to_account, amount)
      VALUES (?, 'transfer', ?, ?, ?)`).run(transactionId, fromAccountId, toAccountId, amount);
    return { transactionId, fromAccountId, toAccountId, amount };
  }).immediate();
}
