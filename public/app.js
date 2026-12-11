const accountStorageKey = 'paisa-wallet-account-ids';
const knownAccounts = new Map();
const pendingKeys = new Map();
let selectedAccountId = '';

const accountList = document.querySelector('#account-list');
const emptyState = document.querySelector('#empty-state');
const notice = document.querySelector('#notice');
const depositAccount = document.querySelector('#deposit-account');
const transferFrom = document.querySelector('#transfer-from');
const transferTo = document.querySelector('#transfer-to');

function accountIds() {
  try {
    const ids = JSON.parse(localStorage.getItem(accountStorageKey) || '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveAccountIds(ids) {
  localStorage.setItem(accountStorageKey, JSON.stringify([...new Set(ids)]));
}

function showNotice(message, isError = false) {
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.hidden = false;
}

function clearNotice() {
  notice.hidden = true;
  notice.textContent = '';
  notice.classList.remove('error');
}

function formatPaise(balance) {
  const value = typeof balance === 'bigint' ? balance : BigInt(balance);
  const rupees = (value / 100n).toLocaleString('en-IN');
  const paise = String(value % 100n).padStart(2, '0');
  return `₹${rupees}.${paise}`;
}

async function request(path, options = {}) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || 'The request could not be completed');
  return result;
}

function optionMarkup(account) {
  const option = document.createElement('option');
  option.value = account.id;
  option.textContent = `${account.id.slice(0, 8)}… · ${formatPaise(account.balance)}`;
  return option;
}

function renderAccounts() {
  const accounts = [...knownAccounts.values()];
  accountList.replaceChildren();
  emptyState.hidden = accounts.length !== 0;
  document.querySelector('#account-count').textContent = `${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'} linked`;
  const total = accounts.reduce((sum, account) => sum + BigInt(account.balance), 0n);
  document.querySelector('#total-balance').textContent = formatPaise(total);

  for (const account of accounts) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `account-card${account.id === selectedAccountId ? ' selected' : ''}`;
    card.setAttribute('aria-pressed', String(account.id === selectedAccountId));
    card.innerHTML = '<span class="account-top"><span class="account-name">Wallet account</span><span class="account-dot" aria-hidden="true">◈</span></span>';
    const balance = document.createElement('span');
    balance.className = 'account-balance';
    balance.textContent = formatPaise(account.balance);
    const id = document.createElement('span');
    id.className = 'account-id';
    id.textContent = account.id;
    card.append(balance, id);
    card.addEventListener('click', () => {
      selectedAccountId = account.id;
      syncAccountSelects();
      renderAccounts();
    });
    accountList.append(card);
  }
  syncAccountSelects();
}

function fillSelect(select, accounts, preferredId) {
  const previousValue = select.value;
  select.replaceChildren();
  for (const account of accounts) select.append(optionMarkup(account));
  const nextValue = accounts.some((account) => account.id === previousValue)
    ? previousValue
    : accounts.some((account) => account.id === preferredId) ? preferredId : accounts[0]?.id;
  if (nextValue) select.value = nextValue;
  select.disabled = accounts.length === 0;
}

function syncAccountSelects() {
  const accounts = [...knownAccounts.values()];
  fillSelect(depositAccount, accounts, selectedAccountId);
  fillSelect(transferFrom, accounts, selectedAccountId);
  const receiver = accounts.find((account) => account.id !== transferFrom.value)?.id;
  fillSelect(transferTo, accounts.filter((account) => account.id !== transferFrom.value), receiver);
  for (const select of [depositAccount, transferFrom, transferTo]) {
    const form = select.closest('form');
    form.querySelector('button[type="submit"]').disabled = select.disabled;
  }
}

async function refreshAccounts() {
  const ids = accountIds();
  const results = await Promise.all(ids.map(async (id) => {
    try {
      return await request(`/accounts/${encodeURIComponent(id)}`);
    } catch {
      return null;
    }
  }));
  const validAccounts = results.filter(Boolean);
  knownAccounts.clear();
  for (const account of validAccounts) knownAccounts.set(account.id, account);
  saveAccountIds(validAccounts.map((account) => account.id));
  if (!knownAccounts.has(selectedAccountId)) selectedAccountId = validAccounts[0]?.id || '';
  renderAccounts();
}

async function addAccount(account) {
  const ids = accountIds();
  ids.push(account.id);
  saveAccountIds(ids);
  knownAccounts.set(account.id, account);
  selectedAccountId = account.id;
  renderAccounts();
}

function keyFor(actionName, body) {
  const bodyText = JSON.stringify(body);
  const previous = pendingKeys.get(actionName);
  if (previous?.body === bodyText) return previous.key;
  const key = crypto.randomUUID();
  pendingKeys.set(actionName, { body: bodyText, key });
  return key;
}

async function submitMoneyAction(actionName, path, body, form) {
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  clearNotice();
  try {
    const result = await request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': keyFor(actionName, body),
      },
      body: JSON.stringify(body),
    });
    pendingKeys.delete(actionName);
    showNotice('Request completed. Your account balances are up to date.');
    await refreshAccounts();
    return result;
  } catch (error) {
    showNotice(error.message, true);
    throw error;
  } finally {
    submitButton.disabled = false;
    syncAccountSelects();
  }
}

document.querySelector('#create-account').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  clearNotice();
  try {
    const account = await request('/accounts', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() } });
    await addAccount(account);
    showNotice('Account created. Its ID is saved in this browser.');
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#link-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  clearNotice();
  const idInput = document.querySelector('#account-id');
  const id = idInput.value.trim();
  try {
    const account = await request(`/accounts/${encodeURIComponent(id)}`);
    await addAccount(account);
    idInput.value = '';
    showNotice('Account linked in this browser.');
  } catch (error) {
    showNotice(error.message, true);
  }
});

document.querySelector('#deposit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const accountId = String(data.get('accountId'));
  const amount = Number(data.get('amount'));
  const body = { amount };
  try {
    await submitMoneyAction(`deposit:${accountId}`, `/accounts/${encodeURIComponent(accountId)}/deposits`, body, form);
    form.reset();
  } catch { /* The request message is shown above the accounts. */ }
});

document.querySelector('#transfer-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const body = {
    fromAccountId: String(data.get('fromAccountId')),
    toAccountId: String(data.get('toAccountId')),
    amount: Number(data.get('amount')),
  };
  try {
    await submitMoneyAction('transfer', '/transfers', body, form);
    form.reset();
  } catch { /* The request message is shown above the accounts. */ }
});

document.querySelector('#transfer-from').addEventListener('change', syncAccountSelects);

refreshAccounts().catch((error) => showNotice(error.message, true));
