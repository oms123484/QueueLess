# QueueLess — Smart Queue Management System

**Software Developer Intern Assessment | MERN stack**

## 1. Problem and objective

Physical queues waste customers' time and make it difficult to estimate when service will be provided. Staff also need a consistent way to call the next customer and manage counter availability. QueueLess digitizes queue entry and exposes queue progress to customers and operators. The objective is a compact full-stack application with persistent data, authenticated role-based access, transactional queue operations and real-time refresh notifications.

## 2. Proposed solution

Customers register, choose an active service and request a daily token. Each customer receives at most one token per service and business date. The customer workspace displays token status, people ahead, estimated waiting time and counter assignment. Administrators configure services, counters and staff accounts. Staff and administrators call waiting tokens in first-in-first-out order, start service, complete a token or skip a called customer. Staff can recover an abandoned serving token with a recorded reason.

## 3. Technology and architecture

| Layer | Technology | Responsibility |
|---|---|---|
| Client | React 19, Vite 6, CSS | Customer, staff and admin workspaces |
| API | Node.js, Express 5 | REST routes, validation, authentication and errors |
| Data | MongoDB replica set, Mongoose 9 | Persistence, unique indexes and transactions |
| Real time | Socket.IO 4 | Authenticated queue-change notifications |
| Security | bcryptjs, JWT, role middleware, express-rate-limit | Password hashing, session validation, access control and login throttling |
| Testing | Node.js built-in test runner | Unit/API tests and opt-in replica-set integration tests |

The React client makes authenticated REST calls to Express. Routes use Mongoose models and the queue service. Operations that must update a token and counter together run in MongoDB transactions. The HTTP server also hosts Socket.IO. After a successful mutation, the server emits a generic queue-change event; clients then fetch their own authorized REST views. A 20-second polling fallback covers missed events and reconnect periods.

## 4. System modules

- **Authentication and authorization:** customer registration, JWT login, identity restoration, one-time administrator bootstrap and administrator-created staff accounts.
- **Service management:** create, edit, activate and deactivate services; configure average service duration.
- **Counter management:** create, edit, activate, deactivate and delete idle counters; protect occupied counters.
- **Queue engine:** allocate daily token numbers, prevent duplicate customer/service/day tokens, assign FIFO tickets, validate state transitions and release counters transactionally.
- **Customer tracking:** token status, people ahead, estimated wait, counter assignment and latest 50 tokens.
- **Operator dashboard:** live queue overview, counter actions and service/status filters.
- **Real-time updates:** authenticated Socket.IO invalidation notifications plus periodic REST refresh.

## 5. Queue logic and database

MongoDB stores `User`, `Service`, `Counter`, `Token` and `TokenSequence` collections. Unique compound indexes on service/date/number and customer/service/date prevent duplicate token numbers and duplicate daily customer tokens. A counter references its current token. Token assignment and counter reservation/release are coordinated in transactions. Business dates use `Asia/Kolkata`.

Token states are `WAITING`, `CALLED`, `SERVING`, `COMPLETED`, `SKIPPED` and `EXPIRED`. A called token can become serving or skipped. A serving token can complete, or be recovered by staff to skipped with an audit reason. Prior-day waiting and called tokens are lazily expired. The counter is reserved when a token is called and released after completion, skip or recovery.

Estimated wait is `ceil(people ahead × average service minutes ÷ active counters)`. If no active counter exists, the estimate is unavailable. It is a basic estimate, not a guaranteed appointment time.

## 6. Verification

The repository includes 54 unit/API test declarations across the backend test files and two replica-set integration test cases. Coverage includes health response, database connection behavior, bootstrap validation, authentication, roles, login rate limiting, business-date handling, model indexes, service/counter management, token idempotency, FIFO allocation, state transitions, recovery, ownership and Socket.IO lifecycle.

Run the checks from the repository root:

```sh
npm test
npm run build
```

For the real MongoDB integration tests, configure `QUEUE_TEST_MONGODB_URI` to a disposable replica-set database whose name ends with `_test`, then run:

```sh
npm run test:replica-set --prefix backend
```

The project archive contains these tests, but the final pass/skip counts must be recorded from a fresh run on the submission environment. A test definition in the repository is not, by itself, evidence that it passed.

## 7. Conclusion and future scope

QueueLess implements a role-based queue workflow with persistent token records, transaction-based token allocation and counter management, and real-time refresh notifications. Future production improvements include password reset, email/SMS notifications, multi-location support, historical wait-time analytics, stronger operational monitoring, accessibility testing and a shared Socket.IO adapter for multi-instance deployments.
