import { createHash } from 'node:crypto';
import { WalletError } from './wallet.js';

function requestHash(method, path, body) {
  const request = JSON.stringify([method, path, body]);
  return createHash('sha256').update(request).digest('hex');
}

export function runIdempotent(db, key, method, path, body, action) {
  if (!key) return { status: 201, body: action() };

  const hash = requestHash(method, path, body);
  return db.transaction(() => {
    const saved = db.prepare(`SELECT request_hash, status_code, response_body
      FROM idempotency_keys WHERE key = ?`).get(key);

    if (saved) {
      if (saved.request_hash !== hash) {
        throw new WalletError('IDEMPOTENCY_KEY_REUSED', 'Idempotency key was already used for a different request', 422);
      }
      return { status: saved.status_code, body: JSON.parse(saved.response_body) };
    }

    let result;
    try {
      result = { status: 201, body: action() };
    } catch (error) {
      if (!(error instanceof WalletError) || error.status === 400 || error.status >= 500) throw error;
      result = {
        status: error.status,
        body: { error: { code: error.code, message: error.message } },
      };
    }

    db.prepare(`INSERT INTO idempotency_keys (key, request_hash, status_code, response_body)
      VALUES (?, ?, ?, ?)`).run(key, hash, result.status, JSON.stringify(result.body));
    return result;
  }).immediate();
}
