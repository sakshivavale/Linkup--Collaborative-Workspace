# LinkUp — Collaborative Classroom Workspace

> **Tagline:** A real-time virtual classroom and collaborative coding workspace built for interactive teaching, live communication, and hands-on learning.

---

## 1. Project Overview

### Purpose & Problem Solved
**LinkUp** is a full-stack web application designed to bridge the gap between video conferencing and hands-on technical instruction. Traditional video-call tools lack built-in, permission-controlled coding environments and interactive whiteboards, forcing teachers and students to juggle multiple disconnected apps. LinkUp unifies live audio/video, screen sharing, a synchronized multi-language code editor with sandboxed execution, an interactive whiteboard, real-time chat, automated attendance tracking, and an AI teaching assistant into a single classroom workspace.

### Target Users
- **Teachers (Hosts):** Create and manage classrooms, start/end live sessions, control per-student permissions (mic, camera, screen share, whiteboard, code editor), manage guest access, view/export attendance, and guide students using shared code and whiteboard tools.
- **Students (Participants):** Join classrooms via a 6-character code or invite link, participate in live video/audio sessions, collaborate on code or the whiteboard when granted permission, use the AI Teaching Assistant, and practice in the standalone Code Playground.
- **Guests:** Optionally join a classroom via a shareable invite link (`/join/:roomCode`) without creating an account, if the host has enabled guest access (with optional host approval).
- **Administrators:** Oversee platform analytics, approve or reject pending teacher registrations, provision pre-approved teachers, and manage the user directory (roles and suspension status).

### Deployment Configuration
- **Blueprint:** Configured for Render (`render.yaml`) with two services:
  - `linkup-api` (Node.js Web Service, health check at `/health`)
  - `linkup-client` (Static Site built from `client/dist` with SPA fallback routing)
- **Docker / Self-Hosting:** `infra/deploy/docker-compose.prod.yml` and `infra/deploy/Caddyfile` are included for containerized deployment, alongside `infra/piston/docker-compose.yml` for self-hosting the Piston code execution engine.

---

## 2. Complete Features List

### Authentication & User Roles
- **Multi-Role Signup & Login:** Email/password authentication powered by Supabase Auth (`/signup`, `/register`, `/login`, `/signin`).
- **Role-Based Access Control (RBAC):**
  - **Student:** Auto-approved upon signup (`APPROVED`). Can join rooms, participate in live sessions, and use the Code Playground.
  - **Teacher:** Registers as `PENDING_TEACHER` (`isApproved: false`) and is gated at `/pending-approval` until an Admin approves the account.
  - **Admin:** Pre-designated admin accounts or elevated users access `/admin`, `/admin/users`, and `/admin/approvals` via `AdminRouteGuard`.
- **Password Reset:** Forgot password (`/forgot-password`) and recovery landing page (`/reset-password`).
- **Profile Management:** Edit display name (`PATCH /api/me`) via `ProfileSettingsModal` and Sign Out.

### Classroom / Room Management
- **Create Room:** Approved teachers can create classrooms with a name, optional description, default participant permissions, and guest access settings (`allowGuests`, `guestRequiresApproval`).
- **Join with 6-Character Code:** Students can join any active room using its unique 6-character `joinCode`.
- **My Classrooms Dashboard:** Displays joined/owned rooms (`RoomCard`) with live session badge, host name, member count, and refresh capability.
- **Invite Links & Guest Access:** Copy shareable invite link (`/join/:roomCode`), toggle guest access, admit/reject waiting guests, and regenerate the 6-character join code.
- **Edit & Archive Rooms:** Hosts can update room details or archive rooms (`EditRoomModal`), and remove members.

### Real-Time Collaboration Features
- **Live Video & Audio:** Two-way WebRTC peer-to-peer video/audio (`usePeerConnections.ts`, `VideoGrid.tsx`, `ParticipantTile.tsx`) with device selection (`DevicePickerModal.tsx`) and LiveKit token endpoint support (`/api/livekit/token`).
- **Screen Sharing:** Host or permitted participants can share their screen (`ScreenShareTile.tsx`).
- **Collaborative Code Editor:** Powered by Monaco Editor (`@monaco-editor/react`), supporting **Python, JavaScript, C++, and Java**. Features a "Pen" (lock/holder) system where one user edits at a time, real-time code sync, language switching, and sandboxed code execution via Piston (with Judge0 fallback).
- **Interactive Whiteboard:** Powered by Excalidraw (`@excalidraw/excalidraw`), syncing drawing elements in real time across participants with persistent state in the database.
- **Live Chat & Raise Hand:** Real-time room chat (`ChatPanel.tsx`) with history persistence, clickable links, and a "Raise Hand" status toggle.
- **Live Captions & Translation:** `LiveCaptions.tsx` and server-side speech translation helper (`server/src/lib/translate.ts`).
- **Standalone Code Playground:** `/playground` route (`PlaygroundPage.tsx`) for practicing code execution outside a live classroom.

### Host / Teacher Controls
- **Session Lifecycle:** Start a live session, leave without ending, or end the session for all participants.
- **Per-Student Permissions:** Toggle `canMic`, `canCamera`, `canScreen`, `canWhiteboard`, and `canCode` per participant, plus a **Mute All** action.
- **Code & Whiteboard Pen Control:** Grant or revoke the editing "pen" for the code editor and whiteboard; respond to student "Request Pen" prompts.
- **Attendance Tracking:** Automatically records join/leave timestamps with grace-period and multi-tab handling. Hosts can view attendance summaries (`AttendancePage.tsx`) and export them to CSV.

### AI Assistant ("Ask AI")
- **AI Teaching Assistant (`AiDrawer.tsx`, `AskAIButton.tsx`):** Accessible in the workspace to ask coding or classroom questions, optionally including the current workspace code as context.
- **Backend Power:** Powered by **Groq SDK** (`groq-sdk`) using `llama-3.3-70b-versatile` (with fallbacks including `qwen/qwen3.8-27b`, `openai/gpt-oss-120b`, `llama-3.1-70b-versatile`) and a **Google Gemini** (`gemini-1.5-flash`) fallback.

### UI/UX Features
- **Dark / Light Theme Toggle:** `ThemeContext.tsx` and `ThemeToggle.tsx` with Tailwind CSS.
- **Responsive Layout & Notifications:** `AppLayout.tsx`, `Header.tsx`, `PermissionToast.tsx` for real-time permission change alerts, and `ErrorBoundary.tsx`.

---

## 3. Tech Stack & Dependencies

| Category | Technology / Library | Exact Version | Where & Why Used |
| :--- | :--- | :--- | :--- |
| **Frontend** | React | `^18.3.1` | Core UI library (`client/`) |
| **Frontend** | React Router DOM | `^6.26.2` | Client-side routing (`client/src/App.tsx`) |
| **Frontend** | TypeScript | `^5.6.2` (client) / `^5.4.5` (server) | Type-safe development across workspaces |
| **Frontend** | Vite | `^5.4.8` | Frontend dev server and production bundler |
| **Styling** | Tailwind CSS | `^3.4.13` | Utility-first styling & dark/light theming |
| **Styling** | Lucide React | `^0.446.0` | UI icons |
| **Collaboration** | `@monaco-editor/react` & `monaco-editor` | `^4.7.0` / `^0.57.0` | Collaborative code editor (`CodeTab.tsx`, `PlaygroundPage.tsx`) |
| **Collaboration** | `@excalidraw/excalidraw` | `^0.18.1` | Interactive shared whiteboard (`WhiteboardTab.tsx`) |
| **Markdown** | `react-markdown` & `remark-gfm` | `^10.1.0` / `^4.0.1` | Rendering AI Assistant responses |
| **Backend** | Node.js & Express | `^4.19.2` | REST API server (`server/src/app.ts`) |
| **Backend** | Helmet & CORS | `^7.2.0` / `^2.8.5` | Security headers & cross-origin configuration |
| **Backend** | Zod | `^3.23.8` | Environment & request payload validation |
| **Real-Time** | Socket.IO & `socket.io-client` | `^4.7.5` | Real-time presence, chat, code/whiteboard sync, WebRTC signaling |
| **Database & Auth** | `@supabase/supabase-js` | `^2.45.4` | PostgreSQL database & authentication (`client` & `server`) |
| **AI Integration** | `groq-sdk` | `^1.6.0` | Primary AI Teaching Assistant completions (`server/src/lib/ai.ts`) |
| **Code Execution** | Piston / Judge0 | External / Self-hosted | Sandboxed execution for Python, JS, C++, Java (`server/src/lib/piston.ts`) |

---

## 4. System Architecture & Data Flow

### High-Level Communication
1. **Frontend (`client/`):** A React SPA served by Vite. It authenticates users directly with **Supabase Auth** (obtaining a JWT), sends REST requests to the **Express API** with the Bearer token, and maintains a persistent **Socket.IO** connection for real-time events.
2. **Backend (`server/`):** An Express + HTTP server hosting both REST endpoints (`app.ts`) and the Socket.IO server (`index.ts`). It verifies Supabase JWTs via `requireAuth` and `socketAuthMiddleware`, and communicates with **Supabase PostgreSQL** using the `SUPABASE_SERVICE_ROLE_KEY`.
3. **Real-Time Media:** WebRTC peer-to-peer connections are established between clients using Socket.IO for signaling (`rtc:offer`, `rtc:answer`, `rtc:ice-candidate`).
4. **External Services:** Code execution requests are proxied through `/api/execute` to **Piston** (or **Judge0**). AI chat requests (`/api/ai/chat`) are routed to **Groq** (with **Gemini** fallback).

### Room Creation & Joining Flow
1. **Create Room:** An approved teacher submits `POST /api/rooms` with room name, description, default permissions, and guest settings. The server generates a unique 6-character `join_code`, inserts the room into `public.rooms`, and adds the teacher as `host` in `public.room_members`.
2. **Join Room (Authenticated):** A student enters the 6-character code, triggering `POST /api/rooms/join`. The server validates the code, adds the student to `public.room_members` with the room's `default_permissions`, and returns `roomId`.
3. **Join Room (Guest):** A guest opens `/join/:roomCode`. The client fetches `GET /api/rooms/:roomCode/preview` and submits `POST /api/rooms/:roomCode/guest-join`. If `guest_requires_approval` is true, the guest waits in a lobby until the host admits them.
4. **Enter Live Workspace:** The client connects to Socket.IO and emits `room:join`. The server verifies membership, joins the socket to `room:<roomId>`, loads current code/whiteboard state, and records attendance if a live session is active.

---

## 5. Project Folder Structure

```text
Linkup/
├── package.json              # Root workspace configuration & test scripts
├── render.yaml               # Render deployment blueprint (API + Static Site)
├── client/                   # React + Vite frontend
│   ├── .env.example          # Client environment variable template
│   ├── package.json
│   └── src/
│       ├── App.tsx           # Route definitions & providers
│       ├── components/       # Shared UI, auth guards, layout, AI drawer
│       ├── context/          # AuthContext, ThemeContext, AiAssistantContext
│       ├── features/         # Feature modules (admin, attendance, auth, dashboard, playground, rooms)
│       └── lib/              # API client, Socket.IO client, Supabase client, invite/guest helpers
├── server/                   # Node.js + Express + Socket.IO backend
│   ├── package.json
│   ├── scripts/              # Automated integration & E2E test scripts
│   └── src/
│       ├── index.ts          # HTTP + Socket.IO server & real-time event handlers
│       ├── app.ts            # Express app & REST API routes
│       ├── api/              # LiveKit token endpoint
│       ├── config/           # Zod-validated environment configuration (env.ts)
│       ├── lib/              # Business logic (ai, attendance, chat, guest, piston, rooms, sessions, supabase, translate)
│       ├── middleware/       # Auth & RBAC middleware
│       └── realtime/         # In-memory & persisted state for presence, code, whiteboard, screenShare
├── shared/                   # Shared TypeScript DTOs & types (@linkup/shared)
│   └── src/dto.ts
├── supabase/
│   ├── email-templates/      # Password reset HTML email templates
│   └── migrations/           # SQL migrations (0001_init.sql through 0010_room_guest_access.sql)
└── infra/                    # Docker Compose, Caddyfile, and Piston runtime setup
```

---

## 6. API Endpoints & Real-Time Events

### REST API Endpoints (`server/src/app.ts`)

| Method | Route | Auth Required | Purpose | Request / Response Summary |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | No | Server health check | Returns `{ status: 'ok' }` |
| `GET` | `/health/execution`, `/api/health/execution` | No | Code execution health | Checks Piston/Judge0 availability |
| `POST` | `/api/auth/register-teacher` | No | Teacher registration | Creates pending teacher profile & notifies admins |
| `GET` | `/api/me` | Yes | Get current user | Returns `Me` profile & role/approval status |
| `PATCH` | `/api/me` | Yes | Update profile | Body: `{ fullName }` → updates user name |
| `GET` | `/api/admin/overview` | Admin | Platform analytics | Returns user, teacher, approval, and room counts |
| `GET` | `/api/admin/users` | Admin | User directory | Returns list of platform users |
| `POST` | `/api/admin/teachers/provision` | Admin | Provision teacher | Creates pre-approved teacher account |
| `PATCH` | `/api/admin/users/:id/role` | Admin | Update user role | Changes user role (`STUDENT`, `TEACHER`, `ADMIN`) |
| `GET` | `/api/rooms` | Yes | List user's rooms | Returns `RoomSummary[]` |
| `POST` | `/api/rooms` | Approved Teacher | Create classroom | Body: `CreateRoomDto` → returns `CreateRoomResponseDto` |
| `POST` | `/api/rooms/join` | Yes | Join via 6-char code | Body: `{ code }` → returns `{ roomId }` |
| `GET` | `/api/rooms/:roomCode/preview` | No | Guest room preview | Returns room name & guest settings |
| `POST` | `/api/rooms/:roomCode/guest-join` | No | Request guest join | Registers guest & returns guest token/status |
| `GET` | `/api/rooms/:roomCode/guest-status/:guestId` | No | Poll guest status | Returns admission status (`pending`, `admitted`, `rejected`) |
| `POST` | `/api/execute`, `/execute` | Yes | Run code | Body: `{ language, code, stdin }` → returns execution output |
| `GET` | `/api/runtimes`, `/runtimes` | No | List supported runtimes | Returns available Piston languages/versions |
| `POST` | `/api/ai/chat`, `/ai/chat` | Yes | AI Teaching Assistant | Body: `AiChatRequest` → returns `AiChatResponse` |

*(Additional room-scoped routes for editing/archiving rooms, regenerating join codes, managing members, starting/ending sessions, fetching chat history, and viewing/exporting attendance are defined in `server/src/app.ts`.)*

### Real-Time Socket.IO Events (`server/src/index.ts`)

| Event Name | Direction | Payload | Purpose |
| :--- | :--- | :--- | :--- |
| `admin:join` | Client → Server | — | Subscribes admin to real-time teacher registration alerts |
| `room:join` / `room:leave` | Client → Server | `{ roomId }` or `roomId` | Joins or leaves a classroom Socket.IO room |
| `room:presence` | Server → Client | Member list & online status | Broadcasts active participants in the room |
| `rtc:offer` / `rtc:answer` / `rtc:ice-candidate` | Bidirectional | `{ to, sdp / candidate }` | WebRTC signaling for peer-to-peer audio/video |
| `media:toggle` | Client → Server | `{ roomId, mic, camera }` | Updates participant's mic/camera state |
| `hand:raise` | Client → Server | `{ roomId, raised }` | Toggles participant's raised-hand indicator |
| `chat:send` / `chat:message` | Bidirectional | `{ roomId, body }` | Sends and broadcasts room chat messages |
| `code:change` / `code:sync` | Bidirectional | `{ roomId, content, language, rev }` | Syncs collaborative Monaco editor state |
| `code:pen-request` / `code:pen-grant` | Bidirectional | `{ roomId, userId }` | Requests or grants/revokes code editor pen |
| `wb:update` / `wb:clear` | Bidirectional | `{ roomId, elements }` | Syncs or clears Excalidraw whiteboard elements |
| `screen:start` / `screen:stop` | Bidirectional | `{ roomId, userId }` | Coordinates active screen-sharing state |

---

## 7. Database Schema / Data Models

Defined in `supabase/migrations/0001_init.sql` through `0010_room_guest_access.sql` with Row-Level Security (RLS) enabled on all tables (backend-only access via service role):

- **`public.profiles`:** `id` (uuid, PK → `auth.users`), `full_name` (text, 1–100 chars), `role` (`user_role`: `teacher`, `student`, `admin`), `is_verified` (boolean), `isApproved` / `is_approved` (boolean), `status` (text), `created_at` (timestamptz).
- **`public.rooms`:** `id` (uuid, PK), `name` (text, 1–80 chars), `description` (text, ≤500 chars), `join_code` (char(6), unique), `owner_id` (uuid → `profiles.id`), `default_permissions` (jsonb), `allow_guests` (boolean, default `false`), `guest_requires_approval` (boolean, default `true`), `archived_at` (timestamptz), `created_at` (timestamptz).
- **`public.room_members`:** Composite PK `(room_id, user_id)`, `member_role` (`host` | `participant`), `can_mic`, `can_camera`, `can_screen`, `can_whiteboard`, `can_code` (booleans), `joined_at`, `updated_at`.
- **`public.live_sessions`:** `id` (uuid, PK), `room_id` (uuid → `rooms.id`), `started_by` (uuid → `profiles.id`), `started_at`, `ended_at`, `livekit_room` (generated unique text). Enforces at most one active session per room.
- **`public.attendance`:** `id` (bigint, PK), `session_id` (uuid → `live_sessions.id`), `room_id` (uuid → `rooms.id`), `user_id` (uuid → `profiles.id`), `joined_at`, `left_at`. Enforces at most one open record per user per session.
- **`public.messages`:** `id` (bigint, PK), `room_id` (uuid), `session_id` (uuid, nullable), `sender_id` (uuid), `body` (text, 1–2000 chars), `created_at`.
- **`public.code_state`:** `room_id` (uuid, PK), `language` (`python` | `javascript` | `cpp` | `java`), `content` (text, ≤64KB), `holder_id` (uuid, nullable), `rev` (integer), `updated_at`.
- **`public.whiteboard_state`:** `room_id` (uuid, PK), `elements` (jsonb), `updated_at`.

---

## 8. Environment Variables (`.env`)

### Client (`client/.env`)
| Variable | Description | Example Placeholder |
| :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | Supabase project URL | `https://your-project.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | Supabase public anonymous key | `your-supabase-anon-key` |
| `VITE_API_BASE_URL` | Backend Express API base URL | `http://localhost:3001` |
| `VITE_API_URL` | Alternative backend API URL | `http://localhost:3001` |
| `VITE_APP_URL` | Frontend URL for auth redirects | `http://localhost:5173` |

### Server (`server/.env`)
| Variable | Description | Example Placeholder |
| :--- | :--- | :--- |
| `PORT` | Backend server port | `3001` |
| `CORS_ORIGIN` | Allowed frontend origin | `http://localhost:5173` |
| `SUPABASE_URL` | Supabase project URL | `https://your-project.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key (secret) | `your-supabase-service-role-key` |
| `PISTON_URL` | Piston code execution API URL | `https://emkc.org/api/v2/piston` |
| `JUDGE0_URL` / `JUDGE0_API_KEY` | Optional Judge0 fallback URL & key | `https://judge0-ce.prapidapi.com` |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | Optional LiveKit SFU credentials | `wss://your-livekit-host` |
| `GROQ_API_KEY` | Groq API key for AI Assistant | `your-groq-api-key` |
| `GROQ_MODEL` | Primary Groq model name | `llama-3.3-70b-versatile` |
| `GEMINI_API_KEY` | Optional Gemini fallback API key | `your-gemini-api-key` |
| `GEMINI_MODEL` | Fallback Gemini model name | `gemini-1.5-flash` |
| `AI_REQUEST_TIMEOUT_MS` | AI request timeout in milliseconds | `25000` |

---

## 9. Installation & Local Setup Guide

1. **Clone the repository:**
   ```bash
   git clone <your-repo-url>
   cd Linkup
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Set up environment variables:**
   - Copy `client/.env.example` to `client/.env` and fill in your Supabase URL, anon key, and local API URL (`http://localhost:3001`).
   - Create `server/.env` with `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GROQ_API_KEY` (or `GEMINI_API_KEY`), `PORT=3001`, and `CORS_ORIGIN=http://localhost:5173`.

4. **Run database migrations:**
   - Apply the SQL files in `supabase/migrations/` (`0001_init.sql` through `0010_room_guest_access.sql`) to your Supabase project.

5. **Start the development servers:**
   - **Backend (Terminal 1):**
     ```bash
     npm run dev:server
     ```
   - **Frontend (Terminal 2):**
     ```bash
     npm run dev
     ```
   - Open `http://localhost:5173` in your browser.

---

## 10. Current Limitations & Future Scope

- **WebRTC Mesh Scalability:** Peer-to-peer WebRTC (`usePeerConnections.ts`) works well for small-to-medium classrooms, but large classes would benefit from fully migrating media routing to the **LiveKit SFU** (token endpoint `/api/livekit/token` is already scaffolded).
- **Code Execution Dependency:** Relies on external Piston (`emkc.org`) or self-hosted Piston (`infra/piston/docker-compose.yml`); public API rate limits may apply under heavy concurrent usage.
- **Whiteboard & Code Persistence:** Currently stores a single latest state per room (`code_state`, `whiteboard_state`); adding version history or multi-file project support is a natural future enhancement.
- **AI Assistant Context:** Currently sends up to 15,000 characters of the active code editor and the last 6 chat messages; expanding to full-session summaries or automated quiz generation (`QuizCard.tsx` is present) can further enrich learning.
