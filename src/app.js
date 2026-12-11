import express from 'express';
import { createAccount, deposit, getBalance, transfer, WalletError } from './wallet.js';

function invalid(message = 'Request body must be a JSON object') {
  return new WalletError('INVALID_REQUEST', message, 400);
}

function objectBody(req) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw invalid();
  return req.body;
}

export function createApp(db) {
  const app = express();
  app.use(express.json());

  app.post('/accounts', (req, res, next) => {
    try {
      if (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length > 0)) {
        throw invalid('Account creation expects an empty body');
      }
      res.status(201).json(createAccount(db));
    } catch (error) { next(error); }
  });

  app.get('/accounts/:id', (req, res, next) => {
    try { res.json(getBalance(db, req.params.id)); } catch (error) { next(error); }
  });

  app.post('/accounts/:id/deposits', (req, res, next) => {
    try {
      const body = objectBody(req);
      res.status(201).json(deposit(db, req.params.id, body.amount));
    } catch (error) { next(error); }
  });

  app.post('/transfers', (req, res, next) => {
    try {
      const body = objectBody(req);
      res.status(201).json(transfer(db, body.fromAccountId, body.toAccountId, body.amount));
    } catch (error) { next(error); }
  });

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
