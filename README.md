# Small wallet service

A small JSON API for accounts, paise deposits, and transfers. Balances and a transaction ledger are stored in SQLite.

The browser interface is served by the same app at `http://localhost:3000`. It can create and link accounts, show balances, deposit, and transfer. Account IDs are saved in the current browser; the balances remain in SQLite.

## Run

Requires Node.js 22.

```sh
npm install && npm start
```

The service listens on port 3000 and creates `./wallet.db` if it does not exist. Set `PORT` or `DB_PATH` to change those defaults.

## Test

```sh
npm test
```

## API examples

With the service running, these commands create two accounts and save their IDs:

```sh
BASE=http://localhost:3000
FROM_ID=$(curl -s -X POST "$BASE/accounts" | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).id')
TO_ID=$(curl -s -X POST "$BASE/accounts" | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).id')
```

Create an account: `curl -X POST "$BASE/accounts"`

Read a balance:

```sh
curl "$BASE/accounts/$FROM_ID"
```

Deposit 500 paise:

```sh
curl -X POST "$BASE/accounts/$FROM_ID/deposits" -H 'Content-Type: application/json' -d '{"amount":500}'
```

Transfer 125 paise:

```sh
curl -X POST "$BASE/transfers" -H 'Content-Type: application/json' -d "{\"fromAccountId\":\"$FROM_ID\",\"toAccountId\":\"$TO_ID\",\"amount\":125}"
```

Retry the same transfer by sending the same key and request body again:

```sh
curl -X POST "$BASE/transfers" -H 'Content-Type: application/json' -H 'Idempotency-Key: transfer-example-1' -d "{\"fromAccountId\":\"$FROM_ID\",\"toAccountId\":\"$TO_ID\",\"amount\":125}"
```

## Design decisions

- Amounts are positive safe integers in paise, so money calculations do not use floating-point rupees.
- Transfers use a guarded debit and an immediate SQLite transaction. The balances and ledger row commit together or roll back together.
- An idempotency key stores the first business response. A retry with the same request replays that response; a different request with the key is rejected. Refused transfers are saved too.

## Limitations

- There is no authentication.
- SQLite is for a single machine; this service is not designed for multiple machines sharing a database.
- Idempotency keys never expire and are not scoped per caller.

## A note for frty2

Idea only: retry-safe requests can be useful for messaging channels and inspection result submissions too.
An idempotency key could help avoid processing the same request twice.
This is a general design idea, not a claim about frty2's systems.

## One thing I'd change

With more time, I would add browser tests for the main user flows, such as creating an account, depositing money, and transferring between accounts. The current tests cover the API and wallet logic, but not a real browser session.

## How I used Codex

I used Codex as a coding assistant to build the project in small steps, help write tests and documentation, and review the code for issues. I ran the tests after each stage and reviewed the changes so I could understand and explain the design choices.
