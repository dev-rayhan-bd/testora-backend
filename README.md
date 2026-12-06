# Testora — E-Learning Backend API

A production-grade **Node.js / TypeScript / Express / MongoDB / Socket.IO** backend powering the **Testora** e-learning mobile application and admin dashboard. Designed for **Semi-Matura**, **Matura**, and **University Entrance Exams** (*Provime Pranuese*), with real-time quiz sessions, per-program entitlement control, cumulative exam readiness analytics, bilingual localization (`en` / `sq`), subscriptions, and e-commerce support.

---

## Tech Stack

- **Runtime & Language:** Node.js, TypeScript (`tsc`)
- **Framework:** Express 5 (`express`, `cors`, `helmet`, `compression`, `express-rate-limit`)
- **Database:** MongoDB with Mongoose (`mongoose`)
- **Real-Time Engine:** Socket.IO (`socket.io`)
- **Validation:** Zod (`zod`) with request & multipart form-data validators
- **Authentication & Security:** JWT (`jsonwebtoken`), `bcrypt`, Google Auth (`google-auth-library`), role-based access control (`student`, `admin`, `super_admin`)
- **Payments & Subscriptions:** RevenueCat REST API verification & webhooks, Stripe (`stripe`) + webhook handler
- **Media & Storage:** AWS S3 (`@aws-sdk/client-s3`), Cloudinary (`cloudinary`), Sharp (`sharp` — automatic WebP optimization up to 1200px width), Multer (`multer`)
- **Background Jobs & Notifications:** `node-cron`, Firebase Admin (`firebase-admin` FCM push notifications), Nodemailer (`nodemailer`)
- **Logging & Tooling:** Winston (`winston`, `winston-daily-rotate-file`), Morgan (`morgan`), ESLint, Prettier, Jest

---

## Key Features

### 1. Authentication & User Account Management
- Email/password registration, login, OTP email verification, and password reset flows.
- Google social login (`google-auth-library` for Web, Android, and iOS client IDs).
- JWT access & refresh token rotation with session tracking (`session` & `otpToken` modules).
- Profile management (`GET /api/v1/user/get-profile`, `PATCH /api/v1/user/update-profile`), profile photo upload & removal (`DELETE /api/v1/user/profile-image` sets `avatar: null` and cleans up S3/Cloudinary assets).
- Account-level persistence for active exam category (`plan`), `faculty`, `activeProgram` (`programId`), and Matura `electiveSubjectId`.

### 2. Multi-Category & Per-Program Study Contexts
- Supports three independent exam categories:
  - **Semi-Matura** (`semi_matura`)
  - **Matura** (`matura`)
  - **Entrance Exams** (`provime` / `entrance_exam`) — isolated per **Faculty** and **Study Program / Department** (`programId`).
- Synchronized faculty & program selection (`POST /api/v1/user/choose-plan`) ensuring `faculty` and `activeProgram` never point to mismatched contexts.
- All statistics, exam readiness, recent activities, and unfinished quizzes are strictly separated per study program for Entrance Exams.

### 3. Real-Time Quiz Engine (REST + Socket.IO)
- **Full Exam Simulation (`POST /api/v1/quiz/start-full-simulation/:testId`):**
  - Supports **Timed** (using configured `durationMinutes`; no 1-minute-per-question fallback; empty duration enforces Untimed-only) and **Untimed** modes.
  - Timed and Untimed attempts of the same test are stored independently.
  - Supports `restart: true` (creates the new clean attempt first, then atomically replaces the identical unfinished attempt) and `replaceSessionId`.
- **Practice by Subject (`POST /api/v1/quiz/start`):**
  - Dynamic question sampling prioritizing unseen questions before backfilling from seen pools.
  - Strict server-side filtering excluding questions from unauthorized/premium tests.
  - Availability endpoint (`GET /api/v1/quiz/practice-availability`) returning total available vs. accessible question counts per subject and year for the selected study program.
- **Duplicate Request Protection:** In-flight creation locks prevent duplicate quiz sessions from rapid taps or concurrent retries.
- **Socket.IO Live Quiz Events:** Real-time question delivery (including full `passage` metadata `title`, `content`, and `questionRange` for every question in a passage group), answer submission, question navigation (persisting `currentIndex` on every `get-question`), bookmarking/starring, and quiz map/summary updates.

### 4. Session Limits, Replacement & Auto-Expiry
- **Configurable Context Limit:** Maximum of `20` unfinished quiz sessions per study context (configurable via `QUIZ_SESSION_LIMIT`), shared across Free and Premium users.
- Returns structured `errorCode: "SESSION_LIMIT_REACHED"` with `limit` in the error payload when capacity is reached.
- **Atomic Replace Flow:** `replaceSessionId` creates the new session and deletes the selected old session in a coordinated operation (preserving the old session if creation fails, and skipping deletion if a slot freed up in the meantime).
- **Last Activity Tracking:** `lastActivityAt` initializes at creation and updates on resume, answer, navigation, and star/unstar — never on timer countdown.
- **Automatic Expiry (`src/helpers/quizcron.ts`):** A `node-cron` job runs every minute to auto-complete expired timed sessions server-side (`status: "completed"`), even when the app is closed. Resuming an expired session returns a clean `"completed"` state rather than an error.

### 5. Exam Readiness & Statistics (`GET /api/v1/home/dashboard/exam-readiness`)
- **Exam Readiness (All-Time Cumulative):** Calculated from unique question IDs (`Q`, including unanswered) and each question's latest completed result (`C`) using:
  - `Overall Preparation (%) = [C / max(Q, 25)] × 100`
  - Matura weighted formula: 3 mandatory subjects (`25%` each) + selected elective subject (`25%`, or `0%` if unselected, max `75%`).
  - Dedicated `PATCH /api/v1/user/elective-subject` endpoint for persisting the student's Matura elective subject.
- **Recent Performance (Rolling 30 Days):** `[Correct / (Correct + Incorrect + Unanswered)] × 100` across the last 30 days (returns `null` when no attempts exist in the window).
- **Dashboard Endpoints:** In-progress sessions (`in-progress-sessions` with `lastActivityAt`, `programId`, `electiveSubjectNameEn/Sq`, `remainingSeconds`), recent activity, study progress, weak topics, and platform stats.

### 6. Subscriptions & 5-Tier Entitlements
- Supports Free, Matura, Semi-Matura, Entrance Exam (per-program & per-faculty), and Full Access plans.
- Server-side entitlement verification (`src/helpers/entitlements.ts`) checking `purchasedPlans`, `purchasedPrograms`, and `purchasedFaculties` on every test, simulation, practice quiz, and availability query.
- RevenueCat mobile in-app purchase verification & webhook sync + Stripe checkout/webhooks.

### 7. Localization (`en` / `sq`)
- Reads `Accept-Language` (`sq` / `en`), `x-language`, query/body parameters, and user profile language.
- Localizes Zod validation errors, `"Validation failed"` responses, API error codes (`SESSION_LIMIT_REACHED`, `VALIDATION_ERROR`, `UPGRADE_REQUIRED`, etc.), subject/program names, and feedback messages.

### 8. Media Storage & Optimization
- Unified `storageService` (`src/app/services/storage.service.ts`) supporting **AWS S3** and **Cloudinary**.
- Automatic image resizing (`width: 1200`, `withoutEnlargement: true`) and WebP conversion via `sharp`.
- Unique timestamp + UUID object keys (`${folder}/${Date.now()}_${filename}_${uuid}.webp`) for automatic cache busting on updates.
- Enforced per-field upload size limits (`5 MB` for profile/question/explanation images, `2 MB` for option images).

### 9. Content Management, E-Commerce & Admin Dashboard
- **Academic Content & Archive:** Tests (official & additional, configurable `durationMinutes`), Questions (with bulk CSV/XLSX import), Passages, Subjects, Faculties, and Departments/Programs.
- **E-Commerce & CMS:** Products, Categories, Orders, Coupons, Shipping settings, Blogs, and Static Content pages.
- **Admin Dashboard APIs (`/api/v1/admin`):** User management, platform overview analytics, and test/question administration.

---

## Project Structure

```text
src/
├── app/
│   ├── cloudinary/         # Legacy Cloudinary helpers
│   ├── errors/             # CustomError, ApiError classes, Mongoose/Zod error formatters
│   ├── middlewares/        # Auth, global error handler, Zod request/form validator, rate limiters, file size validation
│   ├── modules/
│   │   ├── auth/           # Registration, login, Google OAuth, OTP, password reset
│   │   ├── blog/           # Blog posts CRUD
│   │   ├── category/       # E-commerce categories
│   │   ├── content/        # CMS / static content
│   │   ├── coupon/         # Discount coupons
│   │   ├── dashboard/      # Admin dashboard (admin, overview, question/test management, user-management)
│   │   ├── department/     # Study programs / departments
│   │   ├── faculty/        # University faculties
│   │   ├── home/           # Student dashboard (exam readiness, in-progress sessions, recent activity, progress)
│   │   ├── notification/   # In-app & push notifications
│   │   ├── order/          # Order management & Stripe checkout
│   │   ├── otpToken/       # OTP token persistence
│   │   ├── passage/        # Reading comprehension passages
│   │   ├── product/        # Store products
│   │   ├── question/       # Question bank & bulk import
│   │   ├── quiz-session/   # Quiz generation, simulation, practice availability, review, summary
│   │   ├── session/        # Refresh token sessions
│   │   ├── shipping/       # Shipping configuration
│   │   ├── subject/        # Academic subjects
│   │   ├── subscription/   # RevenueCat & subscription management
│   │   ├── test/           # Official & additional test archive
│   │   └── user/           # User profile, avatar, language, plan/program, elective subject
│   ├── routers/            # Express v1 router mounting
│   └── services/           # Unified S3/Cloudinary storage service
├── config/                 # Zod-validated env config, helmet, compression, logger, morgan
├── helpers/                # Entitlements, quiz expiry cron, Firebase FCM, multer uploader, question ordering
├── interfaces/             # Shared TypeScript interfaces & enums
├── public/                 # Static HTML status/health pages
├── socket/                 # Socket.IO server & live quiz event handlers
├── utilities/              # Admin seeding, email sender, OTP/referral helpers
├── webhook/                # Stripe webhook handler
├── app.ts                  # Express app setup
└── server.ts               # Server bootstrap, MongoDB connection, crons, Socket.IO
```

---

## Getting Started

### Prerequisites
- Node.js `>= 18`
- MongoDB instance (local or Atlas)
- AWS S3 bucket (or Cloudinary account)
- Firebase service account (optional, for push notifications)

### Installation

```bash
npm install
```

### Environment Variables

Create a `.env` file in the project root (validated at startup by `src/config/index.ts`):

```env
NODE_ENV=development
PORT=5003
SERVER_NAME=Testora Backend
SERVER_URL=http://localhost:5003
BASE_URL=http://localhost:5003
FRONTEND_URL=http://localhost:3000

MONGODB_URL=mongodb+srv://<user>:<password>@<cluster>/<db>

HASH_SECRET_KEY=your_hash_secret
JWT_ACCESS_TOKEN_SECRET=your_access_secret
JWT_ACCESS_TOKEN_EXPIRESIN=1d
JWT_REFRESH_TOKEN_SECRET=your_refresh_secret
JWT_REFRESH_TOKEN_EXPIRESIN=7d
SALT_ROUNDS=10

OTP_EXPIRY_MINUTES=10
OTP_TOKEN_EXPIRESIN=1m

ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=your_admin_password

GOOGLE_CLIENT_ID_WEB=your_web_client_id
GOOGLE_CLIENT_ID_ANDROID=your_android_client_id
GOOGLE_CLIENT_ID_IOS=your_ios_client_id

APP_ID=your_app_id
SERVER_SECRET=your_server_secret
CALLBACK_SECRET=your_callback_secret

STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...

GMAIL_APP_USER=your_email@gmail.com
GMAIL_APP_PASSWORD=your_app_password

# Storage (auto | s3 | cloudinary)
STORAGE_DRIVER=auto
AWS_ACCESS_KEY_ID=your_aws_key
AWS_SECRET_ACCESS_KEY=your_aws_secret
AWS_REGION=us-east-1
AWS_BUCKET_NAME=your_bucket_name

# Subscriptions & Quiz Config
REVENUECAT_WEBHOOK_AUTH_KEY=your_rc_webhook_key
REVENUECAT_SECRET_KEY=your_rc_secret_key
QUIZ_SESSION_LIMIT=20
```

---

## Available Scripts

| Script | Command | Description |
| :--- | :--- | :--- |
| `npm run dev` | `cross-env NODE_ENV=development ts-node-dev --respawn --transpile-only src/server.ts` | Start development server with hot reload |
| `npm run build` | `tsc` | Compile TypeScript to `dist/` |
| `npm start` | `node dist/server.js` | Run compiled production server |
| `npm run lint` | `eslint src/**/*.ts` | Lint TypeScript source files |
| `npm run lint:fix` | `eslint src/**/*.ts --fix` | Auto-fix lint issues |
| `npm run format` | `prettier --write .` | Format codebase with Prettier |

---

## API Routes Overview (`/api/v1`)

| Prefix | Module |
| :--- | :--- |
| `/auth` | Authentication, login, OTP, password reset, Google OAuth |
| `/user` | Profile, avatar, language, `choose-plan`, `elective-subject`, `verify-subscription`, FCM token |
| `/home/dashboard`, `/home` | Exam readiness, in-progress sessions, recent activity, study progress, weak topics, platform stats |
| `/quiz` | Start practice quiz, start full simulation, practice availability, session status, map, summary, review, delete |
| `/test-archive`, `/test`, `/tests` | Official & additional tests archive |
| `/question`, `/passage`, `/subject`, `/faculty`, `/department` | Academic content & taxonomy |
| `/subscription`, `/subscriptions`, `/webhook`, `/webhooks` | Subscriptions, RevenueCat & Stripe webhooks |
| `/admin` | Admin dashboard management & analytics |
| `/product`, `/products`, `/category`, `/categories`, `/order`, `/orders`, `/coupon`, `/coupons`, `/shipping`, `/shipping-settings` | E-commerce store |
| `/blog`, `/content`, `/notification`, `/notifications` | Blog, CMS content, and notifications |

Health check endpoints:
- `GET /` — Server status HTML page
- `GET /health_check` — JSON health check (`200 OK`)

---

## Socket.IO Quiz Events

| Event | Direction | Description |
| :--- | :--- | :--- |
| `join-quiz` | Client → Server | Join or resume an active quiz session (returns `quiz-completed` cleanly if expired) |
| `quiz-joined` | Server → Client | Emits session state (`remainingSeconds`, `currentIndex`, `mode`, counts) |
| `get-question` | Client → Server | Fetch question by index & persist `currentIndex` + `lastActivityAt` |
| `question` | Server → Client | Emits question payload with options and full `passage` data |
| `submit-answer` | Client → Server | Submit or update an answer & update `lastActivityAt` |
| `answer-result` | Server → Client | Returns correctness and remaining time |
| `navigate-question` | Client → Server | Navigate to a specific question index & update `lastActivityAt` |
| `mark-question` | Client → Server | Toggle bookmark/star on a question & update `lastActivityAt` |
| `mark-updated` | Server → Client | Confirms updated mark state |
| `get-quiz-map` / `quiz-map` | Bidirectional | Fetch live question status map (`current`, `marked`, `answered`, `unanswered`) |
| `complete-quiz` / `quiz-completed` | Bidirectional | Complete quiz or notify auto-completion |
| `expire-quiz` / `quiz-expired` | Bidirectional | Handle timed quiz expiration |
| `leave-quiz` / `leave-review` | Client → Server | Leave active quiz or review page |

---

## Deployment

Configuration files are included for:
- **Render:** `render.yaml` (`yarn && yarn build`, `node dist/server.js`)
- **Vercel:** `vercel.json` (`@vercel/node` targeting `src/server.ts`)
- **PM2:** `pm2` included in dependencies for VPS/EC2 process management
