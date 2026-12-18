# QueueLess — Smart Queue Management System

**Project name:** QueueLess — Smart Queue Management System

**Project description:** QueueLess is a MERN-stack queue management application for service centres, offices and clinics. It replaces physical waiting lines with digital tokens and gives customers visibility into queue progress while allowing staff and administrators to operate service counters. Customers can request and track daily service tokens, while staff manage the queue at service counters and administrators configure services, counters and staff accounts.


## 1. Problem statement and solution

### Problem

Customers at busy service locations often wait without knowing their position or when they may be served. Staff also need a reliable way to identify the next customer, manage counter assignments and keep queue records consistent.

### Proposed solution

A customer registers or signs in, selects an active service and requests a daily token. QueueLess assigns a sequential token number for that service and business date. Customers can view their token status, people ahead, estimated wait and counter assignment. Staff and administrators use an operator dashboard to call the oldest waiting token, start service and complete or skip a token. Administrators configure services, counters and staff accounts.

## 2. Features and role permissions

- Customer registration and JWT-based sign-in.
- Three roles: `CUSTOMER`, `STAFF` and `ADMIN`.
- One token per customer, service and business date; repeated requests return the existing token.
- Sequential token numbers per service and business date, protected by unique indexes and a MongoDB transaction.
- FIFO call-next operation and transactional counter reservation.
- Customer token history (latest 50), queue position and estimated wait.
- Operator queue overview, service/status filters, counter controls and token lifecycle actions.
- Staff recovery of an abandoned `SERVING` token, including a required reason stored with the recovery record.
- Admin management of services, counters and staff accounts.
- Socket.IO queue-change notifications with a 20-second polling fallback.
- Input validation, role and ownership checks, password hashing, login rate limiting and sanitized API errors.
- Responsive React interface.

| Capability | Customer | Staff | Admin |
|---|:---:|:---:|:---:|
| Register and sign in | Yes | Sign in | Sign in |
| Request and track own tokens | Yes | — | — |
| View operator queue overview | — | Yes | Yes |
| Call next, start, complete or skip a called token | — | Yes | Yes |
| Recover an abandoned serving token with a reason | — | Yes | — |
| Create/edit/activate/deactivate services | — | — | Yes |
| Create/edit/activate/deactivate/delete idle counters | — | — | Yes |
| Create and list staff accounts | — | — | Yes |

A service deactivation prevents new token requests but does not delete existing queue records. A counter with an assigned token cannot be deactivated, reassigned or deleted.

## 3. Technology stack

| Layer | Technologies | Use |
|---|---|---|
| Frontend | React 19, Vite 6, JavaScript, CSS | Role-specific single-page interface |
| Backend | Node.js, Express 5 (CommonJS) | REST API, validation and application logic |
| Database | MongoDB 7 replica set, Mongoose 9 | Persistence, indexes and multi-document transactions |
| Real time | Socket.IO 4, socket.io-client | Authenticated queue-change notifications |
| Authentication | JSON Web Token, bcryptjs | Signed sessions and password hashing |
| Request protection | express-rate-limit | Login attempt throttling |
| Development | npm, nodemon, Docker Compose | Dependency management, API reload and local database |
| Testing | Node.js built-in test runner | Unit/API tests and opt-in replica-set integration tests |

The package versions are declared in `backend/package.json` and `frontend/package.json`; the lockfiles pin the resolved dependency tree.

## 4. Architecture

```text
React 19 + Vite client (/app/)
  | REST requests with Authorization: Bearer <JWT>
  | Socket.IO handshake with auth.token
  v
Node.js HTTP server + Express 5
  | JSON parsing, CORS, routes, authentication, role checks
  | queue service and transaction boundaries
  v
MongoDB replica set + Mongoose models
```

The Express application exposes the API and, after a frontend production build, serves the compiled client below `/app/`. The same Node HTTP server hosts Socket.IO. REST endpoints perform the authorized reads and writes. After successful queue or management mutations, the server broadcasts the generic `queue:changed` event; it does not include customer token records in the socket payload. Connected clients then re-fetch data through their role-protected REST endpoints. The frontend also refreshes every 20 seconds, on window focus and after reconnecting.

Socket connections require a valid JWT in the Socket.IO handshake's `auth.token` field. The server disconnects the socket when the token's expiry time is reached. Socket CORS origins are configured using `CLIENT_ORIGINS`.

## 5. Database design

The application defines five Mongoose models:

| Collection/model | Important fields | Purpose and constraints |
|---|---|---|
| `User` | `name`, `email`, `password`, `role` | Unique normalized email; role enum `CUSTOMER`, `STAFF`, `ADMIN`; password excluded from normal query/serialization output. |
| `Service` | `name`, `description`, `averageServiceTime`, `isActive`, `queueRevision` | Unique service name; positive average service duration; active/inactive state. `queueRevision` is an internal write-lock field. |
| `Counter` | `name`, `service`, `currentToken`, `isActive` | References a service and optionally the token currently assigned to the counter; unique counter name per service. |
| `Token` | `customer`, `service`, `counter`, `businessDate`, `number`, `status`, timestamps, `recovery` | Customer's ticket, service/day sequence, lifecycle timestamps and optional recovery audit details. |
| `TokenSequence` | `service`, `businessDate`, `value` | Atomic sequence value for a service/business-date pair. |

### Important indexes

- `User`: unique `email`.
- `Service`: unique `name`.
- `Counter`: unique `{ service, name }`, plus `{ service, isActive }`.
- `Token`: unique `{ service, businessDate, number }` and unique `{ customer, service, businessDate }`; an additional compound index supports ordered queue reads.
- `TokenSequence`: unique `{ service, businessDate }`.

### Token lifecycle

```text
WAITING -> CALLED -> SERVING -> COMPLETED
              |          |
              v          v
           SKIPPED    SKIPPED (staff recovery)

Prior-business-day WAITING/CALLED -> EXPIRED
```

The call-next operation selects the oldest `WAITING` token for the counter's service and current business date. It changes the token to `CALLED` and reserves the counter in the same transaction. A called token can move to `SERVING` or `SKIPPED`; a serving token normally moves to `COMPLETED`, or staff can recover it to `SKIPPED` with an audit reason. Completion, skip and recovery release the counter in the transaction. Prior-day `WAITING` and `CALLED` tokens are lazily marked `EXPIRED`; `SERVING` tokens are not automatically expired.

The business date is calculated in `Asia/Kolkata`, independent of the server's local timezone.

### Estimated wait

For a waiting token:

`estimated minutes = ceil(people ahead × average service minutes ÷ active counters)`

People ahead are earlier-numbered `WAITING`, `CALLED` and `SERVING` tokens for the same service and business date. If no active counter exists, the estimate is `null`. This is a simple estimate based on the configured average service duration, not a guaranteed appointment time or predictive model.

## 6. REST API reference

Base URL for local development: `http://localhost:5000/api`. Protected endpoints require `Authorization: Bearer <JWT>`. The API returns JSON. The `:id`, `:counterId` and `:tokenId` path parameters are MongoDB ObjectIds.

| Method | Path | Access | Purpose |
|---|---|---|---|
| `POST` | `/auth/register` | Public | Register a customer. The requested role is not accepted; registration always creates `CUSTOMER`. |
| `POST` | `/auth/login` | Public, rate-limited | Verify credentials and return JWT plus safe profile. |
| `GET` | `/auth/me` | Authenticated | Return the current user's safe profile. |
| `GET` | `/services` | Public | List active services. |
| `POST` | `/services` | Admin | Create a service. |
| `PATCH` | `/services/:id` | Admin | Update service fields or active state. |
| `DELETE` | `/services/:id` | Admin | Soft-deactivate a service. |
| `GET` | `/counters` | Admin | List counters. |
| `POST` | `/counters` | Admin | Create a counter for an active service. |
| `PATCH` | `/counters/:id` | Admin | Update counter name, service or active state, subject to busy-counter restrictions. |
| `DELETE` | `/counters/:id` | Admin | Delete an idle counter. |
| `GET` | `/users/staff` | Admin | List staff accounts. |
| `POST` | `/users/staff` | Admin | Create a staff account. |
| `GET` | `/queue/mine` | Customer | Return the customer's latest 50 tokens and current details for active tokens. |
| `POST` | `/queue/tokens` | Customer | Request a token using `{ "serviceId": "..." }`; returns 201 for a new token or 200 for an existing daily token. |
| `GET` | `/queue/tokens/:id` | Customer (owner only) | Return an owned token, people ahead and estimated wait. |
| `GET` | `/queue/overview` | Staff/Admin | Return current-day queue, service and counter overview. |
| `POST` | `/queue/counters/:counterId/call-next` | Staff/Admin | Call the oldest waiting token for the counter's service. |
| `PATCH` | `/queue/counters/:counterId/tokens/:tokenId/status` | Staff/Admin | Change a called token to `SERVING` or `SKIPPED`, or a serving token to `COMPLETED`, using `{ "status": "..." }`. |
| `POST` | `/queue/counters/:counterId/tokens/:tokenId/recover` | Staff only | Recover the assigned serving token using `{ "reason": "..." }`. |

## 7. Real-time communication

1. After login, the React client stores the JWT in `sessionStorage` and opens a Socket.IO connection with `auth: { token }`.
2. Socket middleware verifies the JWT and confirms that its subject still identifies an existing user.
3. After a successful token, counter or service mutation, the API calls the notification helper and the server emits `queue:changed` without private payload data.
4. Each connected client responds by refreshing its own data through the REST API. API role and ownership checks remain authoritative.
5. The client also refreshes every 20 seconds and on browser focus. This polling catches missed socket events and queue expiry changes.
6. On socket disconnect or connection error, the UI indicates polling mode; the periodic refresh continues. On reconnect, the client refreshes immediately.

## 8. Installation and execution

### Prerequisites

- Node.js 20.19 or later and npm.
- Docker Desktop with Docker Compose, or a MongoDB replica set such as a suitable MongoDB Atlas deployment.
- MongoDB must run as a replica set because token issuance and queue operations use transactions. A standalone MongoDB server is not sufficient.

### 1. Install dependencies

From the repository root:

```sh
npm run install:all
```

This runs `npm ci` for the backend and frontend using their lockfiles.

### 2. Start the local MongoDB replica set

With Docker Desktop running:

```sh
docker compose up -d
docker compose ps
```

The Compose file uses `mongo:7`, starts `mongod` with replica-set name `rs0`, initializes a single-member replica set through its health check and persists data in the `queue-data` volume. The MongoDB port is bound to `127.0.0.1` for local development.

For Atlas or another existing replica set, skip Docker and configure its connection URI in the backend environment file.

### 3. Create backend environment settings

```sh
npm run setup:env
```

The script creates `backend/.env` only if it does not already exist. It generates a random 48-byte JWT secret and a random initial administrator password, writes local MongoDB and CORS defaults, and prints the initial admin credentials once. Store the generated password securely. The default bootstrap email is `admin@example.com`.

Alternatively, copy `backend/.env.example` to `backend/.env` and supply the required values manually. Generate a JWT secret with:

```sh
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

For Atlas, replace `MONGO_URI` with the replica-set connection string and ensure network access is configured. Never commit `.env` files or real credentials.

### 4. Bootstrap the first administrator

```sh
npm run bootstrap:admin
```

This is a one-time operation per database. It validates the bootstrap environment before connecting, writes a marker to `adminBootstrapLocks`, refuses subsequent bootstrap attempts and creates an `ADMIN` account. Use the email and password configured in `backend/.env`.

### 5. Run frontend and backend in development

Open two terminals at the repository root.

Terminal 1:

```sh
npm run dev:api
```

Terminal 2:

```sh
npm run dev:web
```

Open `http://localhost:5173/app/`. The Vite development server proxies `/api` and `/socket.io` to `http://127.0.0.1:5000`. The backend health endpoint is `http://localhost:5000/`.

### Production-style local run

Build the frontend and start the backend:

```sh
npm run build
npm start
```

Open `http://localhost:5000/app/`. Express serves `frontend/dist` under `/app/` and Socket.IO shares the backend HTTP server.

## 9. Environment variables

| Variable | Used by | Required | Description |
|---|---|---:|---|
| `PORT` | Backend | No | HTTP port; defaults to `5000`. |
| `MONGO_URI` | Backend | Yes | MongoDB replica-set connection string. |
| `JWT_SECRET` | Backend | Yes | At least 32 bytes of non-repetitive secret material; do not use a placeholder. |
| `JWT_EXPIRES_IN` | Backend | No | JWT lifetime accepted by `jsonwebtoken`; code default is `1h`. The setup script writes `8h`. |
| `CLIENT_ORIGINS` | Backend / Socket.IO | No | Comma-separated allowed browser origins. Defaults include localhost Vite and preview origins. |
| `BOOTSTRAP_ADMIN_NAME` | Bootstrap script | Yes for bootstrap | Initial administrator display name. |
| `BOOTSTRAP_ADMIN_EMAIL` | Bootstrap script | Yes for bootstrap | Initial administrator email. |
| `BOOTSTRAP_ADMIN_PASSWORD` | Bootstrap script | Yes for bootstrap | Initial administrator password, 8–72 UTF-8 bytes. |
| `VITE_API_URL` | Frontend build | No | API origin without a trailing slash; leave blank when using the Vite proxy or same-origin `/app/` deployment. |
| `QUEUE_TEST_MONGODB_URI` | Integration tests | Only for integration tests | Disposable replica-set URI. The database name must end in `_test`. |

The committed `backend/.env.example` also contains a `VITE_API_URL` line; the Vite client reads this setting from its own build environment (normally `frontend/.env` or the build environment), not from the backend process.

## 10. Testing and validation

### Unit and API tests

```sh
npm test
```

The backend uses Node's built-in test runner (`node --test`). The repository contains 54 test declarations across the backend test files, covering health response, database connection handling, administrator bootstrap, password hashing, JWT authentication, roles, login throttling, business-date handling, model indexes, service/counter management, token idempotency and concurrency, FIFO allocation, state transitions, recovery, ownership and error handling.

### Frontend production build

```sh
npm run build
```

This runs the Vite production build and writes the compiled client to `frontend/dist`.

### Replica-set integration tests

Use a dedicated disposable database whose name ends with `_test`. Do not point these tests at production or personal data.

PowerShell:

```powershell
$env:QUEUE_TEST_MONGODB_URI = "mongodb://127.0.0.1:27017/queueless_test?replicaSet=rs0"
npm run test:replica-set --prefix backend
```

macOS/Linux:

```sh
QUEUE_TEST_MONGODB_URI='mongodb://127.0.0.1:27017/queueless_test?replicaSet=rs0' npm run test:replica-set --prefix backend
```

The two integration test cases exercise real replica-set behavior, including concurrent queue operations and an authenticated HTTP/Socket.IO queue lifecycle. They skip when `QUEUE_TEST_MONGODB_URI` is not set and enforce the `_test` database-name suffix.

**Verification note:** the source archive contains the tests described above. Re-run the commands in the target environment before submission and record the actual pass/skip counts; a source-code audit alone does not establish that a test run succeeded.

## 11. Security and error handling

- Passwords are hashed with `bcryptjs` using 12 salt rounds. Password fields are excluded from normal model queries and removed from serialized user objects.
- Login uses a generic invalid-credentials response, performs a dummy bcrypt comparison for unknown accounts and is limited to five attempts per 15-minute window per limiter key.
- JWTs are signed with a configured secret; startup validates secret strength and authenticated requests re-load the user record.
- Route middleware enforces `CUSTOMER`, `STAFF` and `ADMIN` permissions. Customer token detail endpoints query by both token ID and authenticated customer ID.
- Socket.IO requires a valid JWT and emits invalidation-only events rather than personal queue data.
- Request JSON bodies are limited to 32 KB. CORS is restricted to configured origins.
- Validation errors, duplicate-key conflicts, invalid JSON and queue business-rule errors are mapped to JSON responses. Unexpected server errors return a generic message rather than exposing stack traces or internal details.
- `.env` files, dependency directories and build output are excluded by `.gitignore`; only `.env.example` templates are intended for version control.

## 12. Known limitations and future improvements

- The application is a small, single-instance assessment project, not a hardened multi-tenant production service.
- JWTs are stored in browser `sessionStorage`; a new tab has a separate session and an expired token requires signing in again.
- There is no password reset, email/SMS notification, external booking integration or multi-location tenancy.
- Wait estimates use configured average service time and active counter count; they do not learn from historical service durations.
- Socket.IO notifications are broadcast in-process. Multiple API instances would require a shared adapter such as Redis and coordinated deployment configuration.
- Customer history is limited to the latest 50 tokens. The operator view includes today's tokens and older tokens that remain `SERVING`.
- `WAITING` and `CALLED` tokens are expired lazily when queue operations or overview reads process the relevant service; this is not a separate scheduled background job.
- Production use would require HTTPS, production-grade secret management, restrictive database network access, monitoring/logging, backup and restore procedures, accessibility testing and operational review.

## 13. Directory structure

```text
QueueLess/
├── backend/
│   ├── scripts/
│   │   └── bootstrapAdmin.js
│   ├── src/
│   │   ├── auth/                 # Password hashing and verification
│   │   ├── config/               # MongoDB, JWT and business-date configuration
│   │   ├── middleware/           # Authentication, role authorization, errors
│   │   ├── models/               # User, Service, Counter, Token, TokenSequence
│   │   ├── routes/               # Auth, service, counter, user and queue APIs
│   │   ├── services/             # Transactional queue logic and service lock
│   │   ├── sockets/              # Authenticated Socket.IO queue notifications
│   │   ├── app.js                # Express application and route mounting
│   │   └── server.js             # MongoDB startup and HTTP/Socket.IO server
│   ├── tests/                    # Unit and API tests
│   ├── integration-tests/        # Real MongoDB replica-set tests
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── App.jsx               # Session, workspace navigation and live refresh
│   │   ├── Auth.jsx              # Registration and sign-in
│   │   ├── Customer.jsx          # Customer token views
│   │   ├── Operator.jsx          # Staff/admin dashboards and management
│   │   ├── api.js                # REST API client
│   │   ├── ui.jsx                # Shared UI components and resource hooks
│   │   ├── App.css
│   │   └── index.css
│   ├── .env.example
│   ├── index.html
│   ├── package.json
│   └── vite.config.js
├── scripts/setupEnv.js           # Local environment and admin credential setup
├── docker-compose.yml            # Local MongoDB 7 replica set
├── package.json                  # Root development scripts
├── PROJECT_REPORT.md
├── README.md
└── AI_DEVELOPMENT_LOG.md
```

## 14. Screenshots and short demonstration
![login page](image.png)
![DashBoard](image-1.png)
![Token](image-2.png)

## 15. Troubleshooting

- **MongoDB connection fails:** check `MONGO_URI`, Atlas network access, or `docker compose ps` and wait for the MongoDB health check to pass.
- **Transaction/replica-set error:** use a replica-set URI. A standalone MongoDB instance cannot support the queue transactions.
- **JWT configuration error:** set a strong `JWT_SECRET` of at least 32 bytes; do not leave the example value blank.
- **No services are listed:** sign in as Admin and create an active service and a counter.
- **Frontend cannot reach the API:** check that both development servers are running and that the Vite proxy targets port 5000. For a separate frontend host, set `VITE_API_URL` at build time and add its exact origin to `CLIENT_ORIGINS`.
- **UI shows polling mode:** check Socket.IO connectivity and CORS configuration. The client continues to refresh every 20 seconds while disconnected.
- **Port is already in use:** stop the process using the port or change `PORT`; update the Vite proxy target if the backend port changes.

## 16. AI development experience — Code0

I used Code0 (Frigga's VS Code extension) during the early stages of QueueLess development to help establish the project foundation and work through backend setup tasks. I used it as a coding assistant: I reviewed the proposed structure and implementation, checked that changes matched the project requirements, and continued development in stages rather than accepting generated code without review.

The following are four specific Code0-assisted task areas recorded during development. The descriptions are concise summaries, not verbatim prompt quotations:

1. **Initial MERN project scaffolding:** Set up the React/Vite frontend and Express backend structure, package configuration, basic scripts, environment-example files and setup documentation.
2. **Backend health-check endpoint:** Add a basic Express health endpoint so the backend's availability can be checked, together with a focused test for that endpoint.
3. **MongoDB connection configuration:** Prepare the backend database connection module and environment-based `MONGO_URI` configuration, keeping actual credentials outside committed source files.
4. **Initial administrator bootstrap validation:** Work through the bootstrap flow so MongoDB URI, administrator name, email and password are validated before connecting to the database or writing the bootstrap marker.

Code0's usage limit was reached during development. I continued the remaining implementation and refinement using other tools and my own review. In particular, this README does not attribute the later queue-management, authentication/role-permission or Socket.IO work to Code0. More detail about the early Code0 tasks and the limits of the available prompt history is recorded in [`AI_DEVELOPMENT_LOG.md`](AI_DEVELOPMENT_LOG.md).

## 17. AI development log

See [`AI_DEVELOPMENT_LOG.md`](AI_DEVELOPMENT_LOG.md) for the task-by-task record, evidence in the repository, review notes and reflection. The task descriptions above are summaries; they should not be treated as exact quotations of the original Code0 prompts.
