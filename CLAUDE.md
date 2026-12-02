# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development
npm run dev          # Start dev server with ts-node-dev (hot reload)

# Build
npm run build        # Compile TypeScript to dist/

# Production
npm start            # Run compiled dist/server.js

# Linting & formatting
npm run lint         # ESLint on src/**/*.ts
npm run lint:fix     # Auto-fix lint errors
npm run format       # Prettier format
```

No test runner is configured yet (Jest is installed but no jest.config exists).

## Architecture

**Express 5 + TypeScript + MongoDB (Mongoose) + Socket.io**

### Entry Points
- `src/server.ts` — connects MongoDB, initializes Firebase, starts quiz crons, binds Socket.io, seeds admin
- `src/app.ts` — Express app setup (middlewares, routers, error handling)

### Request Lifecycle
1. Request hits `src/app/routers/index.ts` → `/v1` prefix → `src/app/routers/version1.ts`
2. Route files register handlers using `asyncHandler` from `src/shared/asynchandler.ts`
3. Controller calls service, service calls Mongoose models directly
4. Response via `sendResponse()` from `src/shared/sendResponse.ts` — always returns `{ statusCode, success, status, message, meta?, data? }`

### Module Structure
Every feature lives in `src/app/modules/<name>/` with files named `<name>.{route,controller,service,model,zod}.ts`. The router in `version1.ts` mounts each module's route file.

### Auth
- `src/app/middlewares/auth.middleware.ts` — JWT Bearer token middleware, call as `authMiddleware(...roles)` to guard routes
- Roles come from `USER_ROLE` in `src/app/modules/user/user.constant.ts`
- Token invalidation: checks `passwordChangedAt` against JWT `iat`; blocked/unverified users are rejected

### QueryBuilder
`src/builder/QueryBuilder.ts` — chainable Mongoose query builder. Use `new QueryBuilder(Model.find(), req.query).search([...fields]).filter().sort().paginate().fields()` then call `.countTotal()` for pagination meta.

### Error Handling
Throw subclasses from `src/app/errors/request/apiError.ts` (`BadRequestError`, `NotFoundError`, `UnauthorizedError`, etc.). These extend `CustomError` from `customError.ts` and are caught by the global error middleware.

### File Uploads
`src/helpers/fileuploader.ts` — single `uploadFile()` multer middleware handles all upload fields. After upload, files land in `req.files`. Upload to Cloudinary via `src/app/cloudinary/` or S3 via AWS SDK; the driver is selected by `STORAGE_DRIVER` env var.

### Socket.io
`src/socket/connectSocket.ts` — initialized once after HTTP server starts. Uses the same JWT auth as HTTP. Quiz events are handled in `src/socket/quiz/` and registered via `handleQuizEvents`.

### Transactions
Use `withTransaction(async (session) => { ... })` from `src/helpers/withTransaction.ts` for any multi-document writes.

## Environment Variables
Config is validated at startup via Zod in `src/config/index.ts`. All required keys must be in `.env`. Key vars: `MONGODB_URL`, `JWT_ACCESS_TOKEN_SECRET`, `JWT_REFRESH_TOKEN_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `GMAIL_APP_USER`, `GMAIL_APP_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `STORAGE_DRIVER` (`auto`|`cloudinary`|`s3`).
