import express from 'express';
import { fileURLToPath } from 'node:url';
import { createAccount, deposit, getBalance, transfer, WalletError } from './wallet.js';
import { runIdempotent } from './idempotency.js';

function invalid(message = 'Request body must be a JSON object') {
  return new WalletError('INVALID_REQUEST', message, 400);
}

function objectBody(req) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw invalid();
  return req.body;
}

function validateIdempotencyKey(req) {
  const key = req.get('Idempotency-Key');
  if (key !== undefined && (key.length < 1 || key.length > 255)) {
    throw invalid('Idempotency-Key must contain 1 to 255 characters');
  }
  return key;
}

function validateAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw invalid('Amount must be a positive safe integer in paise');
}

function validateAccountId(id) {
  if (typeof id !== 'string' || id.length === 0) throw invalid('Account ids must be non-empty strings');
}

function sendPost(db, req, res, body, action) {
  const result = runIdempotent(db, validateIdempotencyKey(req), req.method, req.path, body, action);
  res.status(result.status).json(result.body);
}

export function createApp(db) {
  const app = express();
  app.use(express.json());

  app.post('/accounts', (req, res, next) => {
    try {
      if (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length > 0)) {
        throw invalid('Account creation expects an empty body');
      }
      sendPost(db, req, res, {}, () => createAccount(db));
    } catch (error) { next(error); }
  });

  app.get('/accounts/:id', (req, res, next) => {
    try { res.json(getBalance(db, req.params.id)); } catch (error) { next(error); }
  });

  app.post('/accounts/:id/deposits', (req, res, next) => {
    try {
      const body = objectBody(req);
      validateAccountId(req.params.id);
      validateAmount(body.amount);
      const validatedBody = { amount: body.amount };
      sendPost(db, req, res, validatedBody, () => deposit(db, req.params.id, validatedBody.amount));
    } catch (error) { next(error); }
  });

  app.post('/transfers', (req, res, next) => {
    try {
      const body = objectBody(req);
      validateAccountId(body.fromAccountId);
      validateAccountId(body.toAccountId);
      validateAmount(body.amount);
      const validatedBody = {
        fromAccountId: body.fromAccountId,
        toAccountId: body.toAccountId,
        amount: body.amount,
      };
      sendPost(db, req, res, validatedBody, () => transfer(
        db, validatedBody.fromAccountId, validatedBody.toAccountId, validatedBody.amount,
      ));
    } catch (error) { next(error); }
  });

  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
      return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Malformed JSON' } });
    }
    if (error instanceof WalletError) {
      return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    }
    console.error(error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });

  return app;
}
