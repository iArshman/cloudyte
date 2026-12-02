# Cloudyte API Documentation

This document provides a comprehensive, production-ready guide to all backend REST API endpoints and OAuth workflows in Cloudyte.
You can use this specification to integrate custom Android / iOS apps, desktop clients, command-line tools, or custom web frontends.

---

## 1. Architecture & Base URL

All API routes are served under the root URL of your deployed Cloudyte server.

- **Base URL Example:** `https://your-domain.com` (or `http://localhost:3000` in local development)
- **Content Type:** JSON (`application/json`) is expected for POST/PATCH bodies, except for `/api/upload/:accountId` which requires `multipart/form-data`.
- **Media Streaming:** Video, audio, and large file download endpoints support HTTP `Range` requests (`206 Partial Content`) for native media players (such as Android ExoPlayer / AVPlayer).

---

## 2. Authentication & Access Tokens

Most endpoints require user authentication. Cloudyte supports two credential types:

1. **Interactive Session** (returned by `POST /api/login` both in the JSON response body and as an `HttpOnly` `cloudyte_session` cookie):
   ```http
   Authorization: Bearer <session_token>
   ```
   *(Browser clients automatically send the `HttpOnly` `cloudyte_session` cookie on same-origin requests such as `<img>`, `<video>`, and downloads without exposing tokens in URLs.)*
2. **Personal Access Token (PAT)** (created via `POST /api/tokens` with fine-grained scopes and optional account/folder confinement — **must** be passed via `Authorization` header):
   ```http
   Authorization: Bearer pat_<token>
   ```
   *(For privilege isolation, PATs are blocked with `403 FORBIDDEN` from managing sessions `/api/sessions*`, tokens `/api/tokens*`, user settings `/api/user/settings`, or `/api/admin/*` routes, even if created by an admin user.)*

*Media Playback & Download Tickets (No Query-String Tokens):*
- Query-string authentication (`?token=...`) is **rejected (`401 UNAUTHORIZED`)** across all endpoints to prevent credential leakage in URLs, logs, and referrers.
- For native media players, download managers, or external tools that cannot set `Authorization` headers or cookies, issue a short-lived or single-use **Download Ticket** (`POST /api/download-tickets` -> `GET /api/download/ticket/:ticket`) or an HMAC-signed media URL (`GET /api/media-link/:accountId/:fileId`).

*Origin / CSRF Protection:*
- When `ALLOWED_ORIGINS` (comma-separated origin list) is configured, state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) carrying an `Origin` header are validated strictly against the allowlist (`403 FORBIDDEN` on mismatch).
- Even when `ALLOWED_ORIGINS` is unset, cookie-authenticated state-changing requests require a matching same-origin `Origin` header.

*Admin Basic Auth:*
When `ADMIN_USERNAME` and `ADMIN_PASSWORD` are explicitly configured in the server environment, admin endpoints also accept HTTP Basic Auth (default credentials are disabled outside automated tests):
```http
Authorization: Basic <base64(admin_username:admin_password)>
```

---

## 3. Public & Auth Endpoints

> **Rate Limiting:** `/api/login` and `/api/register` are rate-limited to 10 requests per minute per IP address. Upload requests are limited to 30 per 15 minutes per IP by default and can be changed with `UPLOAD_REQUESTS_PER_WINDOW`. Exceeding a limit returns HTTP `429` with an `error` message and machine-readable `code: "RATE_LIMITED"`.

New server-level, upload, and rate-limit errors retain the existing string `error` field for compatibility and also include a stable `code` and `requestId` where available. Uploads are rejected with `507 INSUFFICIENT_STORAGE` when the server temporary directory does not have the configured free-space reserve. Provider uploads and cross-account transfers are bounded by per-account concurrency limits to prevent upstream overload.

### 3.0 Standard Error Response Format
Every error response across all routes follows a consistent JSON envelope:
```json
{
  "error": "Human-readable message",
  "code": "MACHINE_READABLE_CODE",
  "requestId": "e559cb22-a7b2-4b5c-b2ed-7425a501c252",
  "retryable": true
}
```
- **Standard Error Codes:** `BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `PROVIDER_ERROR`, `UPLOAD_FAILED`, `TRANSFER_FAILED`, `INSUFFICIENT_STORAGE`, `INTERNAL_ERROR` (plus domain-specific E2EE/session codes listed in Section 11.7).
- **Request Tracing:** Every HTTP response includes an `X-Request-Id` header matching `requestId`. Clients may also supply their own `X-Request-Id` header for end-to-end correlation.

### 3.1 Health Check
Liveness and uptime monitor.
- **Method & Route:** `GET /healthz`
- **Auth Required:** No
- **Response (200 OK):**
  ```json
  {
    "ok": true,
    "uptimeSec": 3600
  }
  ```

### 3.1.1 Readiness Check
Deployment readiness monitor. Returns `200` only when the server is not shutting down, MongoDB is connected, and temporary disk headroom (`MIN_TEMP_FREE_BYTES`) is available; otherwise returns `503`.
- **Method & Route:** `GET /readyz`
- **Auth Required:** No
- **Response (200 OK):**
  ```json
  {
    "ok": true,
    "status": "ready",
    "mongo": true,
    "diskHeadroom": true
  }
  ```

For large cross-account transfers and multi-file backups, clients can opt into durable background processing (`?async=true` on `/api/files/move` and `/api/files/copy`, or `POST /api/backups/batch`). The server returns `202 Accepted` and a job ID; jobs are leased, heartbeated, and persisted in MongoDB.

### 3.2 Get Public Settings
Returns the global registration policy.
- **Method & Route:** `GET /api/public/settings`
- **Auth Required:** No
- **Response:**
  ```json
  {
    "registrationEnabled": true,
    "webRegistrationEnabled": true,
    "botRegistrationEnabled": true
  }
  ```

### 3.3 User Registration
Register a new user account if public registration is enabled. Subject to rate limits (10 req/min).
- **Method & Route:** `POST /api/register`
- **Auth Required:** No
- **Request Body (JSON):**
  ```json
  {
    "username": "alice",
    "password": "strongpassword123"
  }
  ```
- **Response (200 OK):**
  ```json
  {
    "success": true
  }
  ```
- **Errors:** `400 Bad Request` (missing fields, username taken, registration disabled), `429 Too Many Requests`.

### 3.4 User Login (with Progressive Throttling & Lockout)
Authenticate with username and password to receive a persistent session token and an `HttpOnly` `cloudyte_session` cookie (`SameSite=None; Secure; Partitioned` over HTTPS, `SameSite=Lax` on local HTTP).
- **Method & Route:** `POST /api/login`
- **Auth Required:** No
- **Brute-Force & Enumeration Protection:**
  - Tracked per `(username, client IP)` pair and per client IP (`LOGIN_WINDOW_MS`, default 15 minutes) using the socket IP (or proxy IP only when `TRUST_PROXY` is configured), preventing spoofed `X-Forwarded-For` bypasses or remote lockout DoS.
  - Applies a progressive delay (`250ms`, `500ms`, `1000ms`, up to `2000ms`) starting after the 2nd failed attempt.
  - Locks out after `LOGIN_MAX_ATTEMPTS` (default 5) failed attempts for `LOGIN_LOCKOUT_MS` (default 15 minutes), returning `429 RATE_LIMITED` with a `Retry-After` header.
  - Returns a uniform `401 Unauthorized` (`"Invalid credentials"`) with constant-time dummy bcrypt verification for nonexistent or deactivated users to prevent username enumeration.
- **Request Body (JSON):**
  ```json
  {
    "username": "alice",
    "password": "strongpassword123"
  }
  ```
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "token": "4f8a9e2b1c7d...",
    "username": "alice",
    "isAdmin": false
  }
  ```
- **Errors:** `401 Unauthorized` (`"Invalid credentials"`), `429 Too Many Requests` (rate limit or login lockout active).

### 3.5 Logout
Revokes the current session (`revokedAt`) in MongoDB, evicts it from the in-memory auth cache, and clears the `cloudyte_session` cookie.
- **Method & Route:** `POST /api/logout`
- **Auth Required:** Yes
- **Response (200 OK):**
  ```json
  {
    "success": true
  }
  ```

### 3.6 Active Device Sessions, IP History & Sliding Expiry
List or revoke active login sessions for the authenticated user (raw tokens are never returned). Requires an **interactive session** (PATs return `403 FORBIDDEN`).
- **Sliding Session Expiry & Device Tracking:** Sessions default to a 30-day TTL (`expiresAt`), slide forward automatically on activity, and track `deviceName`, `userAgent`, current `ip`, and recent `ipHistory` (up to 10 distinct IPs).
- **List Sessions:** `GET /api/sessions`
  - **Response (200 OK):** Array of `{ sessionId, deviceName, userAgent, ip, ipHistory, createdAt, lastActiveAt, lastUsedAt, expiresAt, isCurrent }`.
- **Revoke Session:** `DELETE /api/sessions/:sessionId`
  - Marks the session as revoked (`revokedAt`) and immediately invalidates it (`200 OK`: `{ "success": true }`).

### 3.7 Personal Access Tokens (PATs) with Scopes & Confinement
Issue scoped, revocable API tokens for CLI tools, AI assistants (MCP/OpenAPI), automation scripts, or third-party integrations without exposing a full user session. Managing tokens (`/api/tokens*`) requires an **interactive session** (PATs return `403 FORBIDDEN`).
- **Supported Scopes:**
  - `read`: Read-only access (`GET` / `HEAD` endpoints such as file listings, downloads, thumbnails, storage summary, manifests).
  - `write`: Upload files, create folders, rename, copy, move, and manage upload sessions.
  - `delete`: Soft-delete files, permanently delete files, and empty trash.
  - `share`: Create or revoke public share links (`/api/share*`).
- **Privilege Isolation:** PATs never inherit admin privileges and are always blocked from `/api/admin/*`, `/api/tokens*`, `/api/sessions*`, and `/api/user/settings`.
- **Account & Folder Confinement:**
  - If `accountId` is set on the token, `GET /api/accounts` and `GET /api/shares` are filtered to that account, and requests targeting any other `accountId` are rejected with `403 FORBIDDEN`.
  - If `rootFolderId` is set on the token, requests targeting folders, files, downloads, shares, or manifests outside that root folder path are rejected with `403 FORBIDDEN`.
- **List Active Tokens:** `GET /api/tokens`
  - **Response (200 OK):** Array of `{ id, tokenId, name, tokenPreview, scopes, accountId, rootFolderId, createdAt, lastUsedAt, expiresAt }`. The full secret `token` is **only returned once** at creation time and is masked (`pat_xxxxxx…yyyy`) in subsequent listings.
- **Create Token:** `POST /api/tokens`
  - **Request Body (JSON):**
    ```json
    {
      "name": "Backup Script Token",
      "scopes": ["read", "write"],
      "accountId": "65d8a1f2e4b0111111111111",
      "rootFolderId": "backups/2026",
      "expiresInDays": 30
    }
    ```
  - **Response (201 Created):**
    ```json
    {
      "tokenId": "448wphlmrz4k",
      "name": "Backup Script Token",
      "token": "pat_9f8e7d6c5b4a...",
      "scopes": ["read", "write"],
      "accountId": "65d8a1f2e4b0111111111111",
      "rootFolderId": "backups/2026",
      "createdAt": "2026-11-18T09:00:00.000Z",
      "expiresAt": "2026-12-18T09:00:00.000Z"
    }
    ```
- **Revoke Token:** `DELETE /api/tokens/:tokenId`
  - Immediately revokes the token (`200 OK`: `{ "success": true, "revokedTokenId": "..." }`).

---

## 4. User Profile & Settings

### 4.1 Get Current User Profile
Retrieves the logged-in user's profile and preferences.
- **Method & Route:** `GET /api/me`
- **Auth Required:** Yes
- **Response (200 OK):**
  ```json
  {
    "authenticated": true,
    "username": "alice",
    "isAdmin": false,
    "settings": {
      "username": "alice",
      "backupEnabled": true,
      "backupAccId": "65d8a1f2e4b0...",
      "isDefaultAccId": "65d8a1f2e4b0..."
    }
  }
  ```

### 4.2 Update User Settings
Configures default storage drive and automated backup drive preferences.
- **Method & Route:** `POST /api/user/settings`
- **Auth Required:** Yes (interactive session only; PATs return `403 FORBIDDEN`)
- **Request Body (JSON):**
  ```json
  {
    "backupEnabled": true,
    "backupAccId": "65d8a1f2e4b0...",
    "isDefaultAccId": "65d8a1f2e4b0..."
  }
  ```
- **Response (200 OK):**
  ```json
  {
    "success": true
  }
  ```

---

## 5. Storage Accounts & Drive Linking (Google Drive, OneDrive, Telegram)

Cloudyte supports multi-cloud storage drives linked to a user profile.

### 5.1 List Linked Accounts (Drives)
Fetches all drives connected to the current user (Google Drive, OneDrive, Telegram Drive), along with real-time storage quota and usage.
- **Method & Route:** `GET /api/accounts`
- **Auth Required:** Yes
- **Query Params:** `userId` *(Optional, Admin only - view drives of a specific user)*
- **Response (200 OK):**
  ```json
  [
    {
      "id": "65d8a1f2e4b0111111111111",
      "name": "My Telegram Drive",
      "email": "Channel: -1001987654321",
      "accountType": "tgdrive",
      "usage": "2.40 GB",
      "total": "∞",
      "percentage": 0,
      "fileCount": 42,
      "isDefault": true
    },
    {
      "id": "65d8a1f2e4b0222222222222",
      "name": "Alice Google Drive",
      "email": "alice@gmail.com",
      "accountType": "google",
      "usage": "11.20 GB",
      "total": "15.00 GB",
      "percentage": 74.6,
      "fileCount": 180,
      "isDefault": false
    },
    {
      "id": "65d8a1f2e4b0333333333333",
      "name": "Alice OneDrive",
      "email": "alice@outlook.com",
      "accountType": "onedrive",
      "usage": "1.80 GB",
      "total": "5.00 GB",
      "percentage": 36.0,
      "fileCount": 55,
      "isDefault": false
    }
  ]
  ```

### 5.2 Get Storage Summary & Category Breakdown
Returns storage usage, quota, file count, and per-category byte breakdown for a specific linked account.
- **Method & Route:** `GET /api/storage/summary?accountId=<id>`
- **Auth Required:** Yes
- **Query Parameters:**
  - `accountId` *(Required)*: The ID of the linked storage account.
- **Caching:**
  - Responses are cached in `NodeCache` for 60 seconds per account and automatically invalidated on file upload, delete, move, and copy.
  - For Google Drive and OneDrive, reuses the 5-minute cached quota fields (`quotaUsage`, `quotaLimit`, `quotaCachedAt`) from `/api/accounts` so the upstream provider is not queried on every request.
- **Response (200 OK — Telegram Drive `tgdrive`):**
  Aggregates `tg_files` with a single MongoDB `$group` stage on `size` bucketed by MIME type and file extension (`image/*`, `video/*`, `audio/*`, pdf/doc/xls/ppt/text types, zip/rar/7z/tar/gz, and everything else):
  ```json
  {
    "accountId": "65d8a1f2e4b0111111111111",
    "accountType": "tgdrive",
    "usedBytes": 2576980377,
    "totalBytes": null,
    "fileCount": 42,
    "categories": {
      "images": 524288000,
      "videos": 1572864000,
      "audio": 104857600,
      "documents": 262144000,
      "archives": 83886080,
      "other": 28940697
    }
  }
  ```
- **Response (200 OK — Google Drive `google` / OneDrive `onedrive`):**
  ```json
  {
    "accountId": "65d8a1f2e4b0222222222222",
    "accountType": "google",
    "usedBytes": 12025908428,
    "totalBytes": 16106127360,
    "fileCount": null,
    "categories": null
  }
  ```

### 5.3 Delete / Unlink Account
Disconnects a storage provider from the user's account.
- **Method & Route:** `DELETE /api/accounts/:id`
- **Auth Required:** Yes
- **Response (200 OK):** `{ "success": true }`

---

### 5.3 Google Drive & OneDrive Linking Workflows (OAuth & Base URL Guide)

When building an Android app or client that needs to link Google Drive or Microsoft OneDrive, the flow uses the server's **Base URL** for OAuth authorization and callback handling.

#### How the OAuth Linking Architecture Works:
1. **Server Base URL (`APP_URL`):**
   The Cloudyte server is configured with an `APP_URL` (for example `https://cloudyte.example.com`). The OAuth callback URLs are registered as:
   - Google: `${APP_URL}/auth/google/callback`
   - Microsoft OneDrive: `${APP_URL}/auth/microsoft/callback` (or configured via `MICROSOFT_REDIRECT_URI`)
2. **Session State Handshake:**
   When the client requests an authorization URL, the server creates a random, short-lived, one-time OAuth `state` record in MongoDB associated with the authenticated user and provider. The raw session token is not sent to Google or Microsoft. When the provider redirects back to the callback URL, the server consumes and validates the state record, attributes the tokens to the correct user ID, and completes the link.

#### 5.3.1 Google Drive OAuth Linking Endpoint
Generates the Google OAuth consent URL for the authenticated user.
- **Method & Route:** `GET /api/auth/drive-link`
- **Auth Required:** Yes (`Authorization: Bearer <session_token>`)
- **Response (200 OK):**
  ```json
  {
    "url": "https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&scope=...&prompt=consent&response_type=code&client_id=...&redirect_uri=https%3A%2F%2Fyour-server.com%2Fauth%2Fgoogle%2Fcallback&state=<one-time-state>"
  }
  ```

#### 5.3.2 OneDrive OAuth Linking Endpoint
Generates the Microsoft OneDrive OAuth consent URL for the authenticated user.
- **Method & Route:** `GET /api/auth/onedrive-link`
- **Auth Required:** Yes (`Authorization: Bearer <session_token>`)
- **Response (200 OK):**
  ```json
  {
    "url": "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=...&response_type=code&redirect_uri=https%3A%2F%2Fyour-server.com%2Fauth%2Fmicrosoft%2Fcallback&response_mode=query&scope=files.readwrite.all+User.Read+offline_access&state=<one-time-state>&prompt=select_account"
  }
  ```

#### 5.3.3 Android / Native Client Integration Steps for OAuth:
1. **Call the Link Endpoint:** In your native app, make an authorized HTTP GET call to `GET /api/auth/drive-link` or `GET /api/auth/onedrive-link`.
2. **Open in Custom Tab / WebView:**
   - Launch the returned `url` in **Android Chrome Custom Tabs** or an in-app browser with cookies enabled.
3. **Consent & Callback Execution:**
   - The user signs in and accepts permissions on Google / Microsoft.
   - Google / Microsoft redirects to `${BASE_URL}/auth/google/callback?code=...&state=...` (or `${BASE_URL}/auth/microsoft/callback`).
   - The Cloudyte server automatically exchanges the authorization code for refresh tokens, saves the linked account to the database, and responds with a success HTML page that calls `window.close()`.
4. **Refresh Accounts List in App:**
   - On returning to the app (e.g. `onResume` / Custom Tab closed), call `GET /api/accounts` to refresh the user's linked drives.

#### 5.3.4 Short-Lived Media Links
Authenticated clients can request a signed media URL when a media component cannot attach an `Authorization` header:

- **Method & Route:** `GET /api/media-link/:accountId/:fileId`
- **Auth Required:** Yes
- **Lifetime:** 10 minutes
- **Response:** `{ "url": "...", "expiresAt": 1770000000000 }`

The returned URL is bound to the exact account and file. The existing bearer-token download path remains supported for compatibility.

#### 5.3.5 Direct Telegram OAuth Route (Optional)
Used when initiating linking from Telegram Bot interactions:
- **Route:** `GET /auth/link?tgId=<telegram_user_id>`

---

### 5.4 Register Telegram Storage Drive
Links a private or public Telegram **Channel**, **Group**, or **Forum Group** (with Topics enabled) as an unlimited cloud storage drive.
*(Note: The Cloudyte bot must be added as an Administrator with post/upload permissions in the Telegram channel or group. In Forum Groups, Telegram Topics automatically map to top-level Cloudyte folders, new group media is auto-indexed in real time, and creating a top-level folder in Cloudyte creates a real Telegram Forum Topic).*
- **Method & Route:** `POST /api/tgdrive/register`
- **Auth Required:** Yes
- **Request Body (JSON):**
  ```json
  {
    "channelId": "-1001987654321",
    "driveName": "My Telegram Cloud"
  }
  ```
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "id": "65d8a1f2e4b0111111111111",
    "channelId": "-1001987654321",
    "name": "My Telegram Cloud",
    "isForum": true,
    "chatType": "supergroup"
  }
  ```
- **Errors:** `400 Bad Request` (missing channel ID or bot lacks admin permissions in channel/group).

### 5.4.1 Bulk Import Telegram History & Forum Topics (JSON)
Imports pre-scanned historical media messages and Forum Group topics (for example, exported via a user-account Telegram scanner script) into an existing Telegram Drive account.
Because Telegram bots cannot iterate historical messages before they joined, importing a JSON index allows the bot (once added as Administrator) to fetch, stream, preview, and download all historical files by `messageId`.
- **Method & Route:** `POST /api/tgdrive/:accountId/import`
- **Auth Required:** Yes (`write` scope; owner of `:accountId`)
- **Payload Limit:** Up to `15 MB` JSON body (max `2,000` topics and `25,000` files per batch; re-imports safely skip duplicate `messageId`s).
- **Request Body (JSON):**
  ```json
  {
    "isForum": true,
    "topics": [
      { "threadId": 1, "name": "General" },
      { "threadId": 12, "name": "Movies" },
      { "threadId": 45, "name": "Documents" }
    ],
    "files": [
      {
        "messageId": 101,
        "threadId": 12,
        "name": "Interstellar.mkv",
        "size": 2147483648,
        "mimeType": "video/x-matroska",
        "date": 1732000000,
        "caption": "1080p BluRay"
      }
    ]
  }
  ```
  - **Supported Field Aliases:**
    - Topics array: `topics`, `threads`, or `folders` (each with `threadId` / `topicId` / `topic_id` / `message_thread_id` / `id` and `name` / `title`).
    - Files array: `files`, `messages`, `media`, or a top-level array (each with `messageId` / `message_id` / `id`, optional `threadId` / `topic_id` / `message_thread_id`, optional `folder` / `topicName`, `name` / `file_name`, `size` / `file_size`, optional `mimeType` / `mime_type`, optional `date` in Unix seconds, ms, or ISO-8601).
    - **Text Messages as `.txt` Notes:** Include `text` (or `message` / `content` / `body`) and/or `type: "note"` / `isNote: true`. Cloudyte auto-generates a `.txt` filename from the first line if `name` is omitted, sets `mimeType: "text/plain"`, computes UTF-8 byte `size`, and serves full previews + HTTP `Range` downloads seamlessly (or fetches `message.message` live from Telegram if inline `text` is omitted).
    - `threadId: 1` (Telegram's General topic) automatically maps to the drive root (`""`).
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "isForum": true,
    "importedTopics": 2,
    "updatedTopics": 0,
    "importedFiles": 1,
    "skippedDuplicates": 0,
    "invalidCount": 0,
    "totalFiles": 1
  }
  ```

### 5.4.2 Bulk Export Telegram Drive Index (JSON)
Downloads all non-trashed files, text notes, and Forum Topic folders of a Telegram Drive account as a portable `.json` file directly compatible with `POST /api/tgdrive/:accountId/import`.
- **Method & Route:** `GET /api/tgdrive/:accountId/export`
- **Auth Required:** Yes (`read` scope; owner of `:accountId`)
- **Response Headers:** `Content-Type: application/json; charset=utf-8`, `Content-Disposition: attachment; filename="<drive-name>-export.json"`
- **Response (200 OK):** `{ "exportedAt": "...", "driveName": "...", "channelId": "...", "isForum": true, "topics": [...], "files": [...] }`

---

### 5.5 Telegram Drive Database & Virtual Filesystem Architecture

Telegram channels natively store media as flat message streams without directories or folder structures, while Forum Groups organize messages into Topics (`message_thread_id`). Cloudyte combines both with a **hybrid storage engine**:
1. **Raw File Binaries:** Stored directly in the linked Telegram channel or group as message attachments (providing virtually unlimited, free cloud storage).
2. **Virtual Filesystem in MongoDB:** All directories, Forum Topic mappings, custom file names, MIME types, and share IDs are indexed and managed in MongoDB collections:
   - **`tg_files` collection:** Stores each file's metadata (`messageId`, `threadId`, `accountId`, `name`, `size`, `mimeType`, `folder`, optional `shareId` created only when explicitly shared, `date`).
   - **`tg_folders` collection:** Stores virtual directory paths and optional Telegram Forum Topic links (`accountId`, `name`, `path`, `threadId`, `createdAt`).

#### Telegram Drive Database Schema:
```typescript
// tg_files Document
interface TgFileDoc {
  _id: ObjectId;          // Unique file ID (used in /api/files/:fileId and /api/download/:accId/:fileId)
  userId?: string;        // Owner user ID
  accountId: ObjectId;    // Linked tgdrive account _id
  messageId: number;      // Telegram message ID in the channel/group
  threadId?: number;      // Optional Telegram Forum Topic ID (message_thread_id)
  shareId?: string;       // Optional 128-bit share code (assigned only when explicitly shared via POST /api/share)
  name: string;           // File display name (e.g. "presentation.pdf")
  size: number;           // File size in bytes
  mimeType: string;       // Detected MIME type
  folder: string;         // Virtual folder path (e.g. "" for root, "Movies" for a Forum Topic)
  caption?: string;       // Optional Telegram message caption
  date: number;           // Unix timestamp (seconds)
}

// tg_folders Document
interface TgFolderDoc {
  _id: ObjectId;
  userId?: string;
  accountId: ObjectId;    // Linked tgdrive account _id
  name: string;           // Folder / Forum Topic name (e.g. "Movies")
  path: string;           // Full folder path (e.g. "Movies" or "Movies/Sci-Fi")
  threadId?: number;      // Optional Telegram Forum Topic ID (top-level topic folders)
  createdAt: number;      // Unix timestamp (seconds)
}
```

#### How Folder Paths Work in Telegram Drive:
- **Root Directory:** Indicated by `""` (empty string) or `"root"`.
- **Subdirectories:** Indicated by relative slash paths, e.g., `"photos"` or `"photos/2026"`.
- **Folder IDs in `GET /api/files`:** Folders in Telegram Drive are returned with IDs prefixed as `folder:<path>` (for example, `folder:photos/2026`). When navigating into this folder, pass `folderId=photos/2026` or `folderId=folder:photos/2026` in subsequent API calls.
- **Zero-Copy Instant Operations:** Because folder hierarchies and names live in the database:
  - Renaming a file updates `name` in `tg_files` instantly without re-uploading to Telegram.
  - Moving a file between folders updates `folder` in `tg_files` instantly without transferring data.
  - Deleting a file checks if other cloned references share the same `messageId`; if it's the last reference, it revokes and deletes the Telegram channel message as well.

---

## 6. File & Folder Operations

### 6.1 List Files and Folders
Fetches files and subfolders within a specific account and directory.
- **Method & Route:** `GET /api/files`
- **Auth Required:** Yes
- **Query Parameters:**
  - `accountId` *(Required)*: ID of the storage account/drive.
  - `folderId` *(Optional)*: Folder ID to view (use `"root"` or omit for the root directory).
  - `search` *(Optional)*: Search keyword to filter items by name.
  - `limit` *(Optional)*: Pagination limit between 1 and 200 (default: `100`).
  - `cursor` *(Optional, tgdrive only)*: Base64-encoded pagination cursor (`${date}:${_id}`).
- **Caching & ETags:**
  - Every account type includes a weak ETag header (`ETag: W/"<hash>"`).
  - Sending `If-None-Match: W/"<hash>"` responds with `304 Not Modified` if data is unchanged.
  - Drive and OneDrive listing queries are cached in a 60-second NodeCache, automatically invalidated upon upload, delete, rename, move, copy, or folder creation.
- **Pagination Headers (tgdrive):**
  - If additional files are available beyond `limit`, the response includes an `X-Next-Cursor` header with the cursor for the next page.
  - Folders are only returned when no `cursor` is provided and no `search` is active.
- **Response (200 OK):** Plain JSON array of normalized items (every item includes formatted `size` and numeric `sizeBytes`):
  ```json
  [
    {
      "id": "folder:documents/work",
      "name": "work",
      "type": "folder",
      "size": "-",
      "sizeBytes": 0,
      "modified": "-",
      "createdAt": "-",
      "folder": "documents/work",
      "isTgDrive": true,
      "updatedAt": 1718000000000,
      "thumbUrl": null
    },
    {
      "id": "65d8a2b5e4b0222222222222",
      "name": "presentation.mp4",
      "type": "video",
      "size": "42.5 MB",
      "sizeBytes": 44564480,
      "modified": "10/27/2026",
      "createdAt": "10/27/2026",
      "mimeType": "video/mp4",
      "folder": "",
      "isTgDrive": true,
      "updatedAt": 1729980000000,
      "thumbUrl": "/api/thumb/65d8a1f2e4b0111111111111/65d8a2b5e4b0222222222222?s=256"
    }
  ]
  ```

### 6.2 Get File Thumbnail
Generates or serves an optimized cover thumbnail for images and videos across Telegram Drive, Google Drive, and OneDrive.
- **Method & Route:** `GET /api/thumb/:accountId/:fileId`
- **Auth Required:** Yes (`Authorization: Bearer <token>` or `cloudyte_session` cookie)
- **Query Parameters:**
  - `s` *(Optional)*: Thumbnail dimension in pixels, clamped between 64 and 512 (default: `256`).
- **Caching & Performance:**
  - **Disk Cache:** Cached locally on disk (`${THUMB_DIR}/${fileId}_${s}.jpg`).
  - **Concurrency:** Limited to 4 parallel image processing pipelines via `p-limit(4)` with deduplication for in-flight requests.
  - **Response Headers:**
    - On 200 OK: `Cache-Control: private, max-age=31536000, immutable`, `ETag: "${fileId}_${s}"`
    - On 404: `Cache-Control: private, max-age=300`
    - Returns `304 Not Modified` if `If-None-Match` matches.
  - **Storage Management:** Directory capped at 500 MB; oldest thumbnails by mtime are pruned periodically.
- **Provider Thumbnail Strategies:**
  - *Telegram Drive:* Downloads the smallest thumbnail >= `s` px from media document thumbs / photo sizes. If none exists and file is an image under 10 MB, downloads and generates from media.
  - *Google Drive:* Fetches Google's `thumbnailLink` and resizes via Sharp (`fit: cover`, `jpeg: 75`).
  - *OneDrive:* Fetches Microsoft Graph item thumbnails (medium/large) and resizes via Sharp.

### 6.3 Create Folder
Creates a new directory in the selected drive.
- **Method & Route:** `POST /api/folders?accountId=:accountId`
- **Auth Required:** Yes
- **Request Body (JSON):**
  ```json
  {
    "name": "Documents",
    "parentId": "root"
  }
  ```
- **Response (200 OK):** `{ "success": true }`

### 6.4 Upload File & Resumable Upload Sessions
Uploads a file to a specific storage drive and destination folder using disk-streamed staging in `TEMP_DIR` (supports files up to 2 GB with zero RAM buffering, per-user concurrency limits, daily upload byte quotas, and `Idempotency-Key` deduplication).

#### 6.4.1 Direct Multipart Upload (`POST /api/upload/:accountId`)
- **Method & Route:** `POST /api/upload/:accountId`
- **Auth Required:** Yes
- **Headers:** `Idempotency-Key: <unique-key>` *(Optional, recommended for safe retries)*
- **Content-Type:** `multipart/form-data`
- **Form Fields:**
  - `file`: Binary file data.
  - `folderId`: Target folder ID (or `"root"`).
  - `idempotencyKey`: Optional idempotency key if not passed via header.
- **Response (200 OK):**
  ```json
  {
    "success": true
  }
  ```

#### 6.4.2 Resumable / Chunked Upload Sessions (`/api/upload-sessions/*`)
Recommended for large files and interrupted networks:
1. **Create Session:** `POST /api/upload-sessions/:accountId`
   - **Headers:** `Idempotency-Key: <key>` *(Optional if passed in JSON body)*
   - **Body (JSON):** `{ "fileName": "video.mp4", "mimeType": "video/mp4", "totalBytes": 104857600, "chunkSize": 2097152, "folderId": "root", "checksum": "<optional-sha256-hex>", "deduplicate": false, "idempotencyKey": "<key>" }` *(Note: `size` and `desiredChunkSize` are also accepted as aliases for `totalBytes` and `chunkSize`)*.
   - **Quota & Duplicate Checks:**
     - Normalizes unsafe characters/path traversal in `fileName` via `normalizeSafeFilename`.
     - Verifies target account storage quota headroom when cached quota metadata is available (`403 INSUFFICIENT_STORAGE` if full).
     - When `deduplicate: true` and `checksum` are supplied, checks if an identical non-trashed file already exists in the target folder and returns `{ deduplicated: true, status: "completed", existingFileId }` (`200 OK`) without re-uploading.
   - **Response (`201 Created` or `200 OK` on idempotent replay):** Returns session descriptor `{ sessionId, status: "active", receivedBytes, totalBytes, chunkSize, expiresAt, ... }`.
2. **Inspect Session State:** `GET /api/upload-sessions/:sessionId`
   - Returns current `status` (`active`, `paused`, `completing`, `completed`, `expired`, `cancelled`), `receivedBytes`, and `totalBytes`.
3. **Upload Chunk (Zero-Double-Write Direct Stream or Multipart):** `PUT /api/upload-sessions/:sessionId/chunks`
   - **Recommended Direct Stream Mode (`Content-Type: application/octet-stream`):** Send raw chunk bytes in the request body with `X-Chunk-Offset: <byte_offset>` (or `Content-Range: bytes <start>-<end>/<total>`), `Content-Length`, and optional `X-Chunk-Sha256: <hex>`. Streams directly into `session.tempPath` while computing SHA-256 on the fly with zero intermediate Multer disk write.
   - **Multipart Mode (`Content-Type: multipart/form-data`):** Send `chunk` binary field + `offset` form field (or `X-Chunk-Offset` / `Content-Range` header) and optional `X-Chunk-Sha256`.
   - **Per-Chunk Integrity:** If `X-Chunk-Sha256` (or `chunkChecksum` body field) is provided and does not match the received chunk digest, the chunk is rejected (`422 BAD_REQUEST`) and the file is truncated back to `session.receivedBytes`.
   - **Response (`200 OK`):** `{ sessionId, receivedBytes, totalBytes, nextOffset, complete }`. Returns `409 UPLOAD_SESSION_NOT_ACTIVE` if paused, `409 UPLOAD_SESSION_OFFSET_CONFLICT` on mismatched offset, or `410 UPLOAD_SESSION_EXPIRED` if expired. Exact chunk replays with matching SHA-256 are acknowledged idempotently (`200 OK`).
4. **Pause Session:** `POST /api/upload-sessions/:sessionId/pause`
   - Transitions an `active` session to `paused` (`200 OK`).
5. **Resume Session:** `POST /api/upload-sessions/:sessionId/resume`
   - Transitions a `paused` session back to `active` (`200 OK`).
6. **Complete Session:** `POST /api/upload-sessions/:sessionId/complete`
   - Acquires a completion lease lock, verifies received byte size and full-file SHA-256 checksum, inspects file magic bytes and ZIP central directory compression ratios via `sniffMagicMimeType` to block archive bombs (`400 ARCHIVE_BOMB_DETECTED`), streams the staged file to the target provider (persisting upstream OneDrive `nextExpectedRanges` or Google Drive resumable upload URIs), records an audit event, and cleans up temporary staging files.
7. **Cancel Session:** `DELETE /api/upload-sessions/:sessionId` (or `POST /api/upload-sessions/:sessionId/cancel`)
   - Marks the session `cancelled` and immediately unlinks staged temp files.

#### 6.4.3 Upload from Remote URL (`POST /api/upload-from-url`)
Server-side remote file fetch ("URL upload / remote leech") that streams any public `http://` or `https://` file directly into Google Drive, OneDrive, or Telegram Drive via a tracked background job (`remote_url_upload`) without using client upload bandwidth.
- **Method & Route:** `POST /api/upload-from-url`
- **Auth Required:** Yes (`write` scope; enforces PAT `accountId` and `rootFolderId` confinement)
- **SSRF & Security Controls:** Validates URL scheme (`http:`/`https:` only), blocks embedded credentials, resolves DNS and blocks all private, loopback, link-local, metadata (`169.254.169.254`), and RFC1918/ULA IP ranges on both initial request and every redirect hop (max 3 hops) with DNS-pinned sockets, enforces temp disk headroom and size limits, and supports live cancellation via `POST /api/jobs/:jobId/cancel`.
- **Request Body (JSON):**
  ```json
  {
    "accountId": "65d8a1f2e4b0111111111111",
    "url": "https://example.com/archive.zip",
    "fileName": "custom-name.zip",
    "folderId": "root"
  }
  ```
- **Response (`202 Accepted`):**
  ```json
  {
    "success": true,
    "async": true,
    "jobId": "job_...",
    "status": "queued",
    "job": { "id": "job_...", "type": "remote_url_upload", "status": "queued", "progressPct": 0 }
  }
  ```
  Poll `GET /api/jobs/:jobId` for real-time stage (`downloading`, `uploading`, `finalizing`), `bytesProcessed`, `totalBytes`, and `progressPct`, or cancel via `POST /api/jobs/:jobId/cancel`.

### 6.5 Download or Stream File (`GET` & `HEAD`)
Streams or downloads a file from any linked drive (Telegram, Google Drive, OneDrive).
- **Method & Route:** `GET /api/download/:accountId/:fileId` and `HEAD /api/download/:accountId/:fileId`
- **Auth Required:** Yes (`Authorization: Bearer <token>`, `cloudyte_session` cookie, or signed media URL — `?token=` query strings are rejected with `401`)
- **Query Parameters:**
  - `preview=1` *(Optional)*: Sets `Content-Disposition: inline` **only** for a strict allowlist of safe non-executable media/document MIME types (`image/png|jpeg|gif|webp|avif|bmp`, `video/mp4|webm|ogg`, `audio/mpeg|ogg|wav|mp4|webm|flac`, `application/pdf`, `text/plain`). Active or non-allowlisted web formats (such as `text/html`, `image/svg+xml`, `application/xml`, `text/javascript`) are always forced to `Content-Disposition: attachment`, `Content-Type: application/octet-stream`, and `Content-Security-Policy: sandbox; default-src 'none'`.
- **Headers, Byte-Range & Resume Streaming:**
  - Always bypasses HTTP gzip/deflate compression on download streams (`Accept-Encoding: identity` upstream) so exact `Content-Length` (total file size) is always preserved for browsers and download managers.
  - Sends `Accept-Ranges: bytes`, `X-Accel-Buffering: no`, `Content-Security-Policy` (sandboxed on downloads, PDF-only scriptless CSP on inline PDFs), `Cache-Control: private, no-cache, no-transform` (or `max-age=86400, no-transform` for unencrypted `?preview=1`), `Content-Type`, `Content-Length`, `ETag`, and RFC 6266 / 5987 safe `Content-Disposition` (`buildSafeContentDisposition`).
  - Supports full RFC 9110 single byte-range requests (`Range: bytes=start-end`, `bytes=start-`, and suffix `bytes=-N`) returning `206 Partial Content` + `Content-Range`, `If-Range` ETag validation (automatically falling back to `200 OK` full file on ETag mismatch), and `416 Range Not Satisfiable` (`Content-Range: bytes */<total>`) on malformed or out-of-bounds ranges.
  - Supports `HEAD` requests (with optional `Range`) to inspect exact file size, `Accept-Ranges`, MIME type, and ETag before downloading bytes.
  - Enforces PAT `rootFolderId` confinement, per-user concurrent download limits (`MAX_CONCURRENT_DOWNLOADS_PER_USER`), and idle-stream timeouts (`DOWNLOAD_IDLE_TIMEOUT_MS`), destroying upstream provider streams immediately on client disconnect.

#### 6.5.1 One-Time & Resumable Download Tickets (`/api/download-tickets`)
Issue a short-lived resumable or single-use download ticket so native media players, external download managers (IDM/ADM), or browser downloads never expose bearer tokens in query strings.
- **Create Download Ticket:** `POST /api/download-tickets`
  - **Auth Required:** Yes (`read` scope)
  - **Request Body (JSON):**
    ```json
    {
      "accountId": "65d8a1f2e4b0111111111111",
      "fileId": "65d8a2b5e4b0222222222222",
      "singleUse": false,
      "ttlSeconds": 3600
    }
    ```
    - Set `singleUse: false` (recommended for browser downloads, download managers, and video players; `ttlSeconds` bounded to `15..3600`) to allow pause/resume and multi-connection byte-range requests until expiry.
    - Set `singleUse: true` (default if omitted) for strict one-shot downloads.
  - **Response (201 Created):**
    ```json
    {
      "ticket": "dlt_to9rx7sqlbwp3n1ow6nnj3g3cj0333sg",
      "downloadUrl": "https://your-domain.com/api/download/ticket/dlt_to9rx7sqlbwp3n1ow6nnj3g3cj0333sg",
      "expiresAt": "2026-11-18T10:52:29.369Z",
      "singleUse": false
    }
    ```
- **Probe Metadata or Stream File via Ticket:** `HEAD /api/download/ticket/:ticket` and `GET /api/download/ticket/:ticket`
  - **Auth Required:** No (the ticket itself is the file-scoped capability)
  - **Behavior:**
    - `HEAD` validates the ticket and returns `Content-Length`, `Accept-Ranges: bytes`, `ETag`, and `Content-Disposition` **without** incrementing `usedCount` (so metadata probes never burn `singleUse: true` tickets).
    - `GET` streams the file uncompressed with full HTTP `Range` (`206` / `If-Range` / `416`) support. For `singleUse: true` tickets, the first `GET` atomically claims the ticket via `findOneAndUpdate` (`usedCount < 1`) so concurrent requests cannot race; subsequent `GET` calls return `410 Gone`. For `singleUse: false` tickets, pause/resume and multi-part range requests work until `expiresAt` or manual revocation (`404`/`410`).
- **Revoke Ticket:** `DELETE /api/download-tickets/:ticket`
  - **Auth Required:** Yes
  - **Response (200 OK):** `{ "success": true, "revokedTicket": "dlt_..." }`

### 6.6 Rename File
Renames an existing file or folder.
- **Method & Route:** `PATCH /api/files/:fileId?accountId=:accountId`
- **Auth Required:** Yes
- **Request Body (JSON):**
  ```json
  {
    "name": "updated_document_name.pdf"
  }
  ```
- **Response (200 OK):** `{ "success": true }`

### 6.7 Delete & Trash / Restore Operations (Telegram Drive, Google Drive & OneDrive)
- **Soft-Delete / Move to Trash:** `DELETE /api/files/:fileId?accountId=:accountId`
  - Soft-deletes the item into the drive's Trash across all three providers (`tgdrive`, `google`, and `onedrive`) and hides it from `GET /api/files`. Pass `?permanent=true` to bypass Trash and permanently delete immediately.
- **List Trash:** `GET /api/trash?accountId=:accountId`
  - Lists trashed items for a specific drive (`accountId=<id>`) or across all linked drives (`accountId=all` or omitted). For OneDrive, merges tracked trashed items with Microsoft Graph Recycle Bin (`/me/drive/special/recyclebin/children`).
- **Restore from Trash:** `POST /api/trash/restore`
  - **Body (JSON):** `{ "accountId": "<id>", "fileId": "<id>" }`
  - Restores the file in Telegram Drive, Google Drive (`trashed: false`), or OneDrive (`/me/drive/items/:id/restore`) and invalidates the drive cache.
- **Permanently Delete Single Item from Trash:** `DELETE /api/trash/:fileId?accountId=:accountId`
  - Permanently removes the file from the provider and revokes the backing Telegram channel message when no references remain.
- **Empty Trash (Per-Drive or All Drives):** `DELETE /api/trash?accountId=:accountId`
  - Permanently deletes all trashed items in the specified drive (or all linked drives if `accountId=all`). Returns `{ "success": true, "deletedCount": <number> }`.

---

## 7. Move & Copy Endpoints (Same-Drive & Cross-Drive Transfer)

Cloudyte features a unified file movement and cloning engine that supports both **intra-drive operations** and **seamless cross-cloud transfers** (e.g. moving a file from Telegram Drive to Google Drive, or copying between two OneDrive accounts).

### 7.1 Move File (`POST /api/files/move`)
Moves a file or folder to a new directory within the same account, or transfers it across different linked storage accounts.

- **Method & Route:** `POST /api/files/move`
- **Auth Required:** Yes
- **Request Body (JSON):**
  ```json
  {
    "sourceAccountId": "65d8a1f2e4b0111111111111",
    "fileId": "65d8a2b5e4b0222222222222",
    "targetAccountId": "65d8a1f2e4b0333333333333",
    "targetFolderId": "root"
  }
  ```
- **Field Details:**
  - `sourceAccountId` *(string, required)*: The account/drive where the file currently resides.
  - `fileId` *(string, required)*: The unique ID of the file to move.
  - `targetAccountId` *(string, required)*: The target account/drive (can be equal to `sourceAccountId` or a different drive).
  - `targetFolderId` *(string, required)*: Destination folder ID (use `"root"` for top-level root folder).
- **Execution Behaviors:**
  - **Same-Account Move (`sourceAccountId === targetAccountId`):**
    - *Telegram Drive:* Instantly updates the folder parent pointer in MongoDB.
    - *Google Drive:* Invokes Google Drive API `drive.files.update` with `addParents` and `removeParents`.
    - *OneDrive:* Invokes Microsoft Graph API `PATCH /me/drive/items/{id}` with `parentReference`.
  - **Cross-Account Transfer (`sourceAccountId !== targetAccountId`):**
    - Streams the file from the source drive into a temporary local buffer (`/tmp`).
    - Uploads the file stream into the target drive under `targetFolderId`.
    - Automatically deletes the original file from the source drive upon successful transfer.
    - Cleans up the temporary buffer.
- **Response (200 OK):**
  ```json
  {
    "success": true
  }
  ```
- For a cross-account transfer, add `?async=true` to receive `202 Accepted` with `{ "success": true, "async": true, "jobId": "...", "status": "queued" }`. Poll `GET /api/jobs/:jobId` for completion.
- **Errors:**
  - `400 Bad Request` (invalid account or unsupported drive type)
  - `404 Not Found` (source file or account does not exist / does not belong to user)
  - `500 Internal Server Error` (transfer or permission failure)

---

### 7.2 Copy File (`POST /api/files/copy`)
Duplicates a file in the destination directory or clones it across different storage providers without altering the source file.

- **Method & Route:** `POST /api/files/copy`
- **Auth Required:** Yes
- **Request Body (JSON):**
  ```json
  {
    "sourceAccountId": "65d8a1f2e4b0111111111111",
    "fileId": "65d8a2b5e4b0222222222222",
    "targetAccountId": "65d8a1f2e4b0333333333333",
    "targetFolderId": "root"
  }
  ```
- **Field Details:**
  - `sourceAccountId` *(string, required)*: The account/drive of the source file.
  - `fileId` *(string, required)*: The unique ID of the file to copy.
  - `targetAccountId` *(string, required)*: The destination account/drive.
  - `targetFolderId` *(string, required)*: Destination folder ID (`"root"` or specific folder ID).
- **Execution Behaviors:**
  - **Same-Account Copy (`sourceAccountId === targetAccountId`):**
    - *Telegram Drive:* Clones the metadata document in MongoDB. If copied into the same folder, automatically appends `" - Copy"` to the filename (e.g. `report - Copy.pdf`).
    - *Google Drive:* Calls Google Drive API `drive.files.copy` with target parent.
    - *OneDrive:* Calls Microsoft Graph API `POST /me/drive/items/{id}/copy` with target parent reference.
  - **Cross-Account Copy (`sourceAccountId !== targetAccountId`):**
    - Streams the source file to a temporary buffer.
    - Uploads the cloned file to the target account.
    - Preserves the original file untouched in the source account.
    - Cleans up the temporary buffer.
- **Response (200 OK):**
  ```json
  {
    "success": true
  }
  ```
- For a cross-account copy, add `?async=true` to receive `202 Accepted` with a durable job ID. Poll `GET /api/jobs/:jobId` for completion.

---

### 7.3 Unified Operation & Multi-Queue Background Jobs (`GET /api/jobs*`, `POST /api/jobs/:jobId/*`)
- **Multi-Queue Worker Architecture:** Processed by up to `MAX_CONCURRENT_JOBS` (default `3`) parallel background workers with atomic MongoDB lease locks (`leaseExpiresAt`, `workerId`), priority ordering, heartbeat tracking, and per-account-pair serialization (`providerLimit("transfer:source:target", 1)`).
- **Supported Queue Types:** `cross_account_transfer`, `batch_backup`, `batch_restore`, `trash_cleanup`, `thumb_generation`, `provider_sync`.
- **Safe Move Verification Fence:** On cross-account moves (`isMove: true`), the worker verifies that the destination provider returned a real file identifier (`id` / `_id` / `messageId`) AND that `verifiedBytes === sourceSize`, then writes `sourceDeleteApproved: true` into `transfer_manifests` before deleting the source file.
- **List Operations:** `GET /api/jobs?status=<optional_status>`
  - Returns the authenticated user's recent background operations.
- **Get Operation Status:** `GET /api/jobs/:jobId`
  - **Response (Unified Operation Model):**
    ```json
    {
      "id": "job_01",
      "jobId": "job_01",
      "userId": "user_1",
      "accountId": "65d8a1f2e4b0111111111111",
      "type": "cross_account_transfer",
      "status": "completed",
      "stage": "completed",
      "source": { "accountId": "65d8a1f2e4b0111111111111", "fileId": "f1" },
      "destination": { "accountId": "65d8a1f2e4b0222222222222", "folderId": "root", "fileId": "gd_99" },
      "progress": 100,
      "progressPct": 100,
      "bytesProcessed": 1024,
      "totalBytes": 1024,
      "itemsProcessed": 1,
      "totalItems": 1,
      "retryCount": 0,
      "attempts": 1,
      "maxAttempts": 3,
      "deadLettered": false,
      "cancellationRequested": false,
      "cancelRequested": false,
      "sourceDeleteApproved": true,
      "createdAt": "2026-11-18T09:00:00.000Z",
      "startedAt": "2026-11-18T09:00:01.000Z",
      "completedAt": "2026-11-18T09:00:03.000Z",
      "expiresAt": null,
      "error": null
    }
    ```
- **Queue Health & Worker Heartbeat Endpoint:** `GET /api/jobs/health`
  - **Auth Required:** Admin interactive session or configured Admin Basic Auth (`403 FORBIDDEN` for non-admin users and PATs).
  - **Response (200 OK):** Returns `{ ok: true, workerId, activeWorkers, maxConcurrentWorkers, maxQueueDepth, lastWorkerHeartbeatAt, workerHeartbeats, totals: { queued, running, failed, deadLettered }, queues: { cross_account_transfer: { queued, running }, ... } }`.
- **Real-Time Job Progress Stream (SSE):** `GET /api/jobs/:jobId/stream`
  - Streams Server-Sent Events (`text/event-stream`) as job `stage` and `progressPct` advance until completion, failure, or cancellation. Capped at **5 concurrent SSE streams per user** (`429 RATE_LIMITED` when exceeded).
- **Cancel Job:** `POST /api/jobs/:jobId/cancel`
  - Cooperatively cancels a `queued` or `running` job, aborts in-flight transfers via an atomic cancellation fence, and guarantees the source file is never deleted on a cancelled move.
- **Retry Failed / Cancelled Job:** `POST /api/jobs/:jobId/retry`
  - Resets `status` to `queued` and clears dead-letter flags so the worker re-processes the job idempotently.

### 7.4 Multi-File Batch Backup, Verification, and Conflict-Safe Restore (`/api/backups/*`)
- **Enqueue Batch Backup:** `POST /api/backups/batch`
  - **Request Body (JSON):**
    ```json
    {
      "sourceAccountId": "65d8a1f2e4b0111111111111",
      "targetAccountId": "65d8a1f2e4b0222222222222",
      "targetFolderId": "root",
      "fileIds": ["65d8a2b5e4b0222222222222", "65d8a2b5e4b0333333333333"],
      "conflictStrategy": "rename"
    }
    ```
  - **Behavior:** Runs in the background job queue (`202 Accepted` with `jobId`). Isolates partial failures so a single failed file is recorded in `manifest.failedFiles` while remaining files complete (`completed_with_errors`). Writes a recovery manifest in `transfer_manifests`.
- **Verify Backup Manifest:** `POST /api/backups/:jobId/verify`
  - Verifies that all backed-up files exist in the target account and match expected byte sizes.
  - **Response (200 OK):** `{ "jobId": "...", "verified": true, "totalItems": 2, "verifiedCount": 2, "failedVerifications": [], "verifiedAt": "..." }`
- **Restore Backup (Non-Destructive Conflict Copies):** `POST /api/backups/:jobId/restore`
  - **Request Body (JSON):** `{ "targetAccountId": "...", "targetFolderId": "root", "conflictStrategy": "rename" }`
  - **Behavior:** Restores completed backup items as a `batch_restore` background job (`202 Accepted`). Defaults to `conflictStrategy: "rename"` so existing destination files are **never silently overwritten** (conflicting filenames are saved as `<name> (conflict copy).<ext>`).

## 8. Public Share Links (7-Point Validated)

Files are private by default — uploading or copying a file never creates a public `shareId`. Every public share request (`/s/:shareId` and `/api/public/download/:shareId`) requires an explicit record in `shares` and enforces a **7-point live validation check**:
1. Active share record exists in `shares`
2. Share is active (`active !== false` and `revoked !== true`)
3. Share has not expired (`expiresAt`)
4. Share download count is within `maxDownloads` (enforced atomically) and `allowDownload !== false`
5. Optional share PIN matches via constant-time comparison (`X-Share-Pin: <pin>` header or signed `HttpOnly` unlock cookie set by `POST /s/:shareId/unlock`; query-string `?pin=` is rejected)
6. Linked storage account exists and is active
7. Underlying file still exists on the provider and is **neither trashed nor permanently deleted**

### 8.1 Create Public Share Link (File or Folder)
Generates a 128-bit URL-safe shareable URL (22 chars) for any non-encrypted file **or entire folder** (across Google Drive, OneDrive, or Telegram Drive) with optional expiration, download cap, and PIN protection.
- **Method & Route:** `POST /api/share`
- **Auth Required:** Yes (`share` scope; enforces PAT `accountId` and `rootFolderId` confinement)
- **Request Body (JSON):**
  ```json
  {
    "accountId": "65d8a1f2e4b0111111111111",
    "itemType": "file",
    "fileId": "65d8a2b5e4b0222222222222",
    "expiresInHours": 48,
    "maxDownloads": 10,
    "pin": "4321",
    "allowDownload": true
  }
  ```
  - For **Folder Sharing**, pass `"itemType": "folder"` with `"folderId"` (or `fileId` set to the folder ID, e.g. `folder:Photos` on TG Drive or the provider folder ID on Google Drive/OneDrive) and optional `"folderName"`.
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "shareId": "1Dr6wDP0dUX4WIIya26gFQ",
    "shareType": "folder",
    "shareUrl": "https://your-domain.com/s/1Dr6wDP0dUX4WIIya26gFQ",
    "downloadUrl": "https://your-domain.com/api/public/download/1Dr6wDP0dUX4WIIya26gFQ/zip",
    "expiresAt": "2026-11-20T09:00:00.000Z",
    "maxDownloads": 10
  }
  ```

### 8.2 List & Revoke Public Shares
- **List Active Shares:** `GET /api/shares`
  - Returns the authenticated user's active shares (filtered to confined `accountId` when called with an account-confined PAT): `{ shareId, shareType, itemName, accountId, fileId, active, allowDownload, expiresAt, maxDownloads, downloadCount, hasPin, createdAt }`.
- **Revoke Share:** `DELETE /api/share/:shareId`
  - Verifies share ownership (or admin) and marks the share as revoked (`revoked: true`, `revokedAt`) so `/s/:shareId`, `/api/public/share/:shareId/items`, and all `/api/public/download/:shareId*` routes immediately return `410 Gone` (`200 OK`: `{ "success": true, "revokedShareId": "..." }`).

### 8.3 Public Direct Download (`GET` & `HEAD`)
Direct binary file stream for shared files (no auth required; pass `X-Share-Pin: <pin>` header or unlock via `POST /s/:shareId/unlock` cookie if PIN-protected). For folder shares, `/api/public/download/:shareId` redirects to `/api/public/download/:shareId/zip`.
- **Method & Route:** `GET /api/public/download/:shareId` and `HEAD /api/public/download/:shareId`
- **Auth Required:** No
- **Response:** Uncompressed binary file stream with exact `Content-Length`, `Accept-Ranges: bytes`, `ETag`, `Cache-Control: private, no-cache, no-transform`, `Content-Security-Policy: sandbox; default-src 'none'`, and safe RFC 6266 `Content-Disposition: attachment`. Supports `HEAD` metadata probes (non-counting) and HTTP `Range` (`206` / `If-Range` / `416`) pause/resume. `maxDownloads` is incremented atomically per download; legitimate mid-file resume chunks from a client that already started at offset `0` within the active resume window do not double-count, while cold `Range: bytes=1-` requests are counted against `maxDownloads`.

### 8.4 Public Folder Share Endpoints (Gallery, Subfolder Browse & Download All ZIP)
When a share has `shareType: "folder"`, visitors can browse subfolders, preview images inline, download individual files, or download the entire folder as a single ZIP archive (encrypted zero-knowledge files are automatically excluded, and strict folder confinement blocks IDOR access to files outside the shared subtree):
- **List Shared Folder Items:** `GET /api/public/share/:shareId/items`
  - **Auth Required:** No (requires PIN unlock cookie or `X-Share-Pin` header if PIN-protected)
  - **Response (`200 OK`):** Returns `{ shareId, shareType: "folder", folderName, allowDownload, expiresAt, maxDownloads, downloadCount, totalFiles, totalBytes, truncated, folders, zipUrl, files }` (up to 500 unencrypted files; zero internal account or user IDs exposed).
- **Download or Preview Single File in Shared Folder:** `GET /api/public/download/:shareId/file/:fileId` (and `HEAD`)
  - Verifies `:fileId` belongs strictly inside the shared folder manifest (returns `404` otherwise).
  - Pass `?inline=1` to render safe raster images (`jpeg`, `png`, `webp`, `gif`, `avif`) inline in the gallery without consuming `maxDownloads`. Explicit file downloads send `Content-Disposition: attachment`, sandbox CSP, and atomically increment `downloadCount`.
- **Download Entire Shared Folder as ZIP:** `GET /api/public/download/:shareId/zip`
  - Streams up to 500 unencrypted files (max 2 GiB) directly as `application/zip` with deduplicated safe entry paths, `Content-Disposition: attachment`, sandbox CSP, and atomic `maxDownloads` enforcement.

### 8.5 Public Share Landing Page & PIN Unlock
Interactive folder gallery (for folder shares) or HTML preview/download page (for single-file shares) for end users.
- **Method & Route:** `GET /s/:shareId` and `POST /s/:shareId/unlock`
- **Auth Required:** No
- **Response:** Single-file shares serve a self-contained HTML landing page with strict CSP and escaped metadata; unlocked folder shares mount the interactive Cloudyte Folder Gallery UI (with subfolder breadcrumbs, search, media filters, grid/list toggle, image lightbox, and one-click Download All ZIP). For PIN-protected shares, browser visits render an inline PIN entry form that posts to `POST /s/:shareId/unlock` (rate-limited after 10 failed attempts per share/IP) and sets a short-lived HMAC-signed `HttpOnly` unlock cookie; API clients can pass `X-Share-Pin: <pin>` directly or `POST /s/:shareId/unlock` with `{ "pin": "..." }`.

---

## 9. Admin Endpoints

All `/api/admin/*` endpoints (and `GET /api/jobs/health`) require an **interactive authenticated session** where `isAdmin: true`, or configured HTTP Basic Auth (`ADMIN_USERNAME`/`ADMIN_PASSWORD`). Personal Access Tokens are always rejected with `403 FORBIDDEN`.

### 9.1 Get Platform Stats
- **Route:** `GET /api/admin/stats`
- **Response:** `{ "totalUsers": 12, "totalAccounts": 25, "totalFiles": 1420 }`

### 9.2 List All Users
- **Route:** `GET /api/admin/users`
- **Response:** Array of user records with creation date, account status, and linked account count.

### 9.3 Get User Details & Accounts
- **Route:** `GET /api/admin/users/:id`
- **Response:** Detailed user record, list of linked drives, and storage stats.

### 9.4 Toggle User Active / Suspended
- **Route:** `POST /api/admin/users/:id/toggle`
- **Response:** `{ "success": true, "isActive": false }`

### 9.5 Delete User Account
Permanently deletes the user and cascade-deletes all linked accounts, file metadata, sessions, API tokens, shares, download tickets, jobs, and owned Temp Drop rooms/files.
- **Route:** `DELETE /api/admin/users/:id`
- **Response:** `{ "success": true }`

### 9.6 Get Global Admin Settings
- **Route:** `GET /api/admin/settings`
- **Response:** Global configuration flags (`registrationEnabled`, `webRegistrationEnabled`, `botRegistrationEnabled`).

### 9.7 Update Global Admin Setting
- **Route:** `POST /api/admin/settings`
- **Request Body (JSON):**
  ```json
  {
    "key": "registrationEnabled",
    "value": false
  }
  ```
- **Response:** `{ "success": true }`

### 9.8 Get System & Provider Observability Metrics
Returns real-time process health, CPU, memory, event-loop lag, open file descriptors, active connections/uploads/downloads, upload/download byte throughput, OAuth refresh failure counts, worker heartbeats, temp/thumb disk usage, job queue depth, dead-letter job counts, cache hit/miss stats, per-provider call telemetry, and active threshold alerts.
- **Method & Route:** `GET /api/admin/metrics`
- **Auth Required:** Admin session or Admin Basic Auth
- **Response (200 OK):**
  ```json
  {
    "uptimeSeconds": 1420,
    "activeConnections": 2,
    "eventLoopLagMs": 1.4,
    "openFileDescriptors": 42,
    "memoryUsage": { "rss": 98566144, "heapTotal": 45088768, "heapUsed": 32112640 },
    "disk": { "tempFreeHeadroomOk": true, "tempDirBytes": 0, "tempFileCount": 0, "thumbDirBytes": 1245184 },
    "uploads": { "activeGlobal": 0, "completed": 15, "failed": 0, "bytesTotal": 104857600 },
    "downloads": { "activeGlobal": 0, "bytesTotal": 52428800 },
    "jobs": {
      "queued": 0,
      "running": 0,
      "failed": 0,
      "deadLetter": 0,
      "transfersCompleted": 8,
      "transfersFailed": 0,
      "workerHeartbeats": 284,
      "lastWorkerHeartbeatAt": "2026-11-18T09:47:29.000Z"
    },
    "oauth": { "refreshFailures": 0 },
    "cache": {
      "driveCacheKeys": 14,
      "driveCacheHits": 120,
      "driveCacheMisses": 14,
      "thumbCacheKeys": 8,
      "failedThumbCacheKeys": 0,
      "authCacheKeys": 3
    },
    "providers": {
      "google": { "calls": 24, "errors": 0, "retries": 1, "totalDurationMs": 3120 },
      "onedrive": { "calls": 10, "errors": 0, "retries": 0, "totalDurationMs": 1450 },
      "telegram": { "calls": 40, "errors": 0, "retries": 0, "totalDurationMs": 980 }
    },
    "alerts": []
  }
  ```

### 9.9 Security & Operational Audit Logs
Queries structured security and operational audit records persisted in `audit_logs` (90-day automatic TTL retention, with automatic credential/token redaction).
- **Method & Route:** `GET /api/admin/audit-logs`
- **Auth Required:** Admin session or Admin Basic Auth
- **Query Parameters:**
  - `userId` *(Optional)*: Filter logs by user ID.
  - `action` *(Optional)*: Filter by audit action (e.g. `login_success`, `login_failed`, `api_token_created`, `api_token_revoked`, `auth_scope_denied`, `auth_confinement_denied`, `file_uploaded`, `file_downloaded`, `file_deleted`, `share_created`, `share_revoked`, `public_share_downloaded`, `oauth_refresh_failed`).
  - `limit` *(Optional)*: Max records to return (`1..500`, default `100`).
- **Response (200 OK):** Array of audit log documents ordered newest-first.

---

## 10. Android & Mobile Developer Quick Reference

| Feature | Endpoint | HTTP Method | Auth | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Health Check** | `/healthz` | GET | None | Liveness check returns `{ "ok": true, "uptimeSec": ... }` |
| **Readiness Check** | `/readyz` | GET | None | Checks MongoDB connectivity and temp disk headroom |
| **Login** | `/api/login` | POST | None | Progressive throttling & lockout; returns Bearer `token` + `HttpOnly` cookie |
| **Register** | `/api/register` | POST | None | Rate limited (10/min) |
| **Active Sessions** | `/api/sessions` | GET / DELETE | Session | Interactive session only (no PATs); list or revoke active device sessions |
| **Personal Access Tokens**| `/api/tokens` | GET / POST / DELETE | Session | Interactive session only; creates scoped PATs (`read`, `write`, `delete`, `share`); lists masked previews |
| **List Drives** | `/api/accounts` | GET | Bearer / Cookie | Returns linked drives (filtered by PAT `accountId` confinement) |
| **Storage Summary** | `/api/storage/summary` | GET | Bearer / Cookie | Pass `?accountId=<id>` or `all`; returns `usedBytes`, `totalBytes`, `fileCount`, `categories` |
| **Google OAuth** | `/api/auth/drive-link` | GET | Bearer / Cookie | Open returned `url` in Chrome Custom Tabs |
| **OneDrive OAuth** | `/api/auth/onedrive-link` | GET | Bearer / Cookie | Open returned `url` in Chrome Custom Tabs |
| **Add TG Drive** | `/api/tgdrive/register` | POST | Bearer / Cookie | Pass `channelId` and `driveName` (verifies Telegram channel admin ownership) |
| **List Files** | `/api/files` | GET | Bearer / Cookie | Supports `cursor`, `limit`, weak ETag 304, returns `sizeBytes`, `updatedAt` & `thumbUrl` |
| **Thumbnail** | `/api/thumb/:accId/:fileId` | GET | Bearer / Cookie | Optimized image/video thumbnail with negative retry cache, `?s=256` |
| **Create Folder** | `/api/folders` | POST | Bearer / Cookie | Pass `name` & `parentId` |
| **Upload File** | `/api/upload/:accountId` | POST | Bearer / Cookie | Multipart Form: `file` & `folderId` + `Idempotency-Key` |
| **Upload Sessions** | `/api/upload-sessions/:accId` | POST / PUT / GET / DELETE | Bearer / Cookie | Resumable chunked uploads (`X-Chunk-Sha256`, deduplication, quota & archive-bomb checks) |
| **Download/Stream** | `/api/download/:accId/:fileId`| GET / HEAD | Bearer / Cookie / Signed | Uncompressed `Content-Length`, `Range`/`If-Range`/`416`, `HEAD`, safe-MIME `?preview=1`, sandbox CSP |
| **Download Tickets** | `/api/download-tickets` | POST / DELETE | Bearer / Cookie | Issue or revoke resumable (`singleUse: false`) or atomic one-time download tickets (`dlt_...`) |
| **Redeem Ticket** | `/api/download/ticket/:ticket`| GET / HEAD | None | Probe size (`HEAD`, non-consuming) or stream/resume file (`Range` 206) via ticket |
| **Trash Management** | `/api/trash` | GET / POST / DELETE | Bearer / Cookie | List trashed files, `/api/trash/restore`, or permanent delete |
| **Move File** | `/api/files/move` | POST | Bearer / Cookie | Supports same-drive & cross-drive transfers (`?async=true` for job queue) |
| **Copy File** | `/api/files/copy` | POST | Bearer / Cookie | Supports same-drive & cross-drive cloning (`?async=true` for job queue) |
| **Jobs Queue** | `/api/jobs` | GET / POST | Bearer / Cookie | Unified Operation model, SSE `/stream` (max 5/user), `/cancel`, `/retry` |
| **Queue Health** | `/api/jobs/health` | GET | Admin | Multi-queue worker heartbeat and queue depth status (admin-only) |
| **Batch Backups** | `/api/backups/batch` | POST | Bearer / Cookie | Background batch backup, `/:jobId/verify`, and conflict-safe `/:jobId/restore` |
| **Share Links** | `/api/share` & `/api/shares` | POST / GET / DELETE | Bearer / Cookie | 128-bit 7-point validated shares with `expiresInHours`, `maxDownloads`, `pin`, and revocation |
| **Public Download**| `/api/public/download/:shareId`| GET / HEAD | None | 7-point validated direct download with atomic `maxDownloads`, `HEAD`, `Content-Length`, & `Range` resume |
| **Temp Spaces** | `/api/temp-rooms` | POST / GET / PATCH / DELETE | Auth (Create/Manage) / Link (Visit) | Authenticated user/admin temporary spaces (temp disk or bound Drive) shareable by link with optional passcode & ZIP download |
| **AI Bridge / MCP** | `/mcp` & `/api/openapi.json` | POST / GET | Bearer (PAT) | Streamable HTTP MCP server (max 20-item JSON-RPC batch) & OpenAPI 3.1 spec |
| **CLI Download** | `/api/cli/download` | GET | None | Downloads zero-dependency `cloudyte.mjs` terminal CLI (HTTPS enforced on remote hosts) |
| **Put Key Backup** | `/api/accounts/:id/encryption/key-backup` | PUT | Bearer / Cookie | Store opaque PBKDF2-wrapped encryption key backup |
| **Get Key Backup** | `/api/accounts/:id/encryption/key-backup` | GET | Bearer / Cookie | Retrieve opaque wrapped encryption key backup |
| **Delete Key Backup**| `/api/accounts/:id/encryption/key-backup` | DELETE | Bearer / Cookie | Delete stored key backup (`204 No Content`) |
| **Admin Metrics** | `/api/admin/metrics` | GET | Admin | Full process, disk, provider, queue, cache, and alert telemetry (interactive admin only) |
| **Admin Audit Logs** | `/api/admin/audit-logs` | GET | Admin | Query structured security and operational audit records (interactive admin only) |

---

## 11. Client-Side End-to-End Encryption (E2EE / Zero-Knowledge Mode)

Cloudyte supports full client-side end-to-end encryption (`CYTE1` binary format with `AES-256-GCM` chunked encryption) while preserving full backward compatibility with plaintext files.

### 11.1 Privacy & Zero-Knowledge Guarantees
- The server stores and streams encrypted `CYTE1` bytes unchanged and **never** decrypts file contents or metadata.
- The server **never** receives, logs, or stores `CONTENT_KEY`, `recoveryPassphrase`, original plaintext filenames, original plaintext MIME types, or plaintext file hashes for encrypted files.
- For encrypted files:
  - Remote filename (`fileName` / `opaqueRemoteName`) must match `^cyte_[A-Za-z0-9_-]{4,120}\.(bin|cyte1|enc)$`.
  - `mimeType` must be `"application/octet-stream"`.
  - `encryptionFormatVersion` must be `1`.
  - `checksum` is the lowercase 64-character hex SHA-256 digest of the **encrypted** bytes.
  - Telegram channel messages use the opaque marker caption `"cloudyte:c1"`.

### 11.2 Encrypted Metadata Envelope
```json
{
  "metadataVersion": 1,
  "algorithm": "AES-256-GCM",
  "keyId": "key_primary_01",
  "nonce": "<base64url-encoded-12-byte-iv>",
  "ciphertext": "<base64url-encoded-ciphertext-and-auth-tag>"
}
```

### 11.3 Direct Encrypted Upload (`POST /api/upload/:accountId`)
In addition to the `file` multipart binary field, include the following form fields when `isEncrypted=true`:
- `isEncrypted`: `"true"`
- `fileName`: `"cyte_<random>.cyte1"`
- `opaqueRemoteName`: `"cyte_<random>.cyte1"` (must equal `fileName`)
- `mimeType`: `"application/octet-stream"`
- `size` / `encryptedSizeBytes`: Exact encrypted byte length
- `checksum`: SHA-256 hex digest of the encrypted file bytes
- `encryptionFormatVersion`: `"1"`
- `encryptionKeyId`: Opaque key identifier (`1..128` chars)
- `encryptedMetadata`: JSON string of the encrypted metadata envelope (max 64 KiB)

### 11.4 Resumable Encrypted Upload Sessions (`/api/upload-sessions/*`)
- **`POST /api/upload-sessions/:accountId`**: Accepts `isEncrypted: true`, `fileName`, `opaqueRemoteName`, `mimeType: "application/octet-stream"`, `size`, `encryptedSizeBytes`, `checksum` (SHA-256 of full encrypted file), `encryptionFormatVersion: 1`, `encryptionKeyId`, `encryptedMetadata`, and `idempotencyKey`.
- **`GET /api/upload-sessions/:sessionId`**: Returns session progress (`receivedBytes`, `totalBytes`) along with `isEncrypted`, `encryptionFormatVersion`, `encryptionKeyId`, `encryptedMetadata`, `opaqueRemoteName`, and `encryptedSizeBytes`.
- **`PUT /api/upload-sessions/:sessionId/chunks`**: Streams encrypted byte chunks. Exact idempotent chunk replays are accepted; conflicting chunk replays or out-of-order offsets return `409 UPLOAD_SESSION_OFFSET_CONFLICT`.
- **`POST /api/upload-sessions/:sessionId/complete`**: Verifies all encrypted bytes were received (`409 ENCRYPTED_UPLOAD_INCOMPLETE` if incomplete) and validates the full-file SHA-256 (`422 ENCRYPTED_CHECKSUM_MISMATCH` on mismatch) before committing to the storage provider.

### 11.5 File Listing, Download, Thumbnail & Share Behavior for Encrypted Files
- **`GET /api/files`**: Each item includes:
  - `isEncrypted`: `boolean`
  - `encryptionFormatVersion`: `1 | null`
  - `encryptionKeyId`: `string | null`
  - `encryptedChecksum`: `string | null`
  - `encryptedMetadata`: `EncryptedMetadataEnvelope | null`
  - `encryptedSizeBytes`: `number` (for encrypted files)
  - `thumbUrl`: Always `null` for encrypted files
  - `type`: Always `"other"` and `mimeType: "application/octet-stream"` for encrypted files
- **`GET /api/download/:accountId/:fileId`**: Streams raw encrypted `CYTE1` bytes with `Content-Type: application/octet-stream`, opaque `Content-Disposition` filename, `ETag: "<encryptedChecksum>"`, and full support for HTTP `Range: bytes=start-end` (`206 Partial Content`).
- **`GET /api/thumb/:accountId/:fileId`**: Immediately returns HTTP `409 Conflict` with `code: "ENCRYPTED_PREVIEW_UNAVAILABLE"` without invoking Sharp or upstream thumbnail APIs.
- **`POST /api/share`**: Immediately returns HTTP `409 Conflict` with `code: "ENCRYPTED_SHARE_UNSUPPORTED"` and never creates a public `shareId`.

### 11.6 Optional Zero-Knowledge Key Backup Endpoints
Clients may store an opaque PBKDF2-wrapped key backup per account. The server never receives the recovery passphrase or unwrapped content key.
- **`PUT /api/accounts/:accountId/encryption/key-backup`**
  - Request Body:
    ```json
    {
      "backupVersion": 1,
      "keyId": "key_primary_01",
      "kdfAlgorithm": "PBKDF2-HMAC-SHA256",
      "kdfIterations": 310000,
      "salt": "<base64url>",
      "wrapAlgorithm": "AES-256-GCM",
      "nonce": "<base64url>",
      "wrappedKey": "<base64url>"
    }
    ```
  - Validates `kdfIterations >= 100000` and max payload size `<= 16 KiB`.
- **`GET /api/accounts/:accountId/encryption/key-backup`**: Returns the stored key backup or `404 KEY_BACKUP_NOT_FOUND`.
- **`DELETE /api/accounts/:accountId/encryption/key-backup`**: Deletes the stored key backup and returns `204 No Content`.

### 11.7 E2EE Error Codes
| Error Code | HTTP Status | Description |
| :--- | :--- | :--- |
| `ENCRYPTED_METADATA_INVALID` | `400` | Missing or malformed `encryptedMetadata` envelope |
| `ENCRYPTED_METADATA_TOO_LARGE` | `413` | `encryptedMetadata` exceeds 64 KiB |
| `OPAQUE_FILENAME_REQUIRED` | `400` | Encrypted file name does not match `cyte_<id>.(bin\|cyte1\|enc)` |
| `ENCRYPTED_MIME_INVALID` | `400` | Encrypted upload MIME type is not `application/octet-stream` |
| `UNSUPPORTED_ENCRYPTION_VERSION` | `400` | `encryptionFormatVersion` is not `1` |
| `ENCRYPTED_SIZE_MISMATCH` | `400` | `size` and `encryptedSizeBytes` do not match |
| `ENCRYPTED_CHECKSUM_MISMATCH` | `422` | Uploaded encrypted bytes do not match expected SHA-256 |
| `ENCRYPTED_UPLOAD_INCOMPLETE` | `409` | Attempted to complete an encrypted upload session with missing bytes |
| `UPLOAD_SESSION_OFFSET_CONFLICT` | `409` | Chunk offset mismatch or conflicting chunk replay |
| `ENCRYPTED_PREVIEW_UNAVAILABLE` | `409` | Server-side thumbnail/preview requested for an encrypted file |
| `ENCRYPTED_SHARE_UNSUPPORTED` | `409` | Public share link requested for an encrypted file |
| `KEY_BACKUP_NOT_FOUND` | `404` | No key backup exists for the requested account |
| `KEY_BACKUP_INVALID` | `400` | Invalid key backup envelope or weak KDF iteration count |
| `KEY_BACKUP_TOO_LARGE` | `413` | Key backup exceeds 16 KiB |
| `ACCOUNT_ACCESS_DENIED` | `403` | Authenticated user does not own the target account, file, or session |

---

## 12. Whole-Drive Manifest, Server-Side Drive Copy/Move & Multi-Bot Worker Pool

### 12.1 Recursive Whole-Drive Manifest (Android / Desktop Native Downloads)
Enumerates all non-trashed folders and files across an account (or a specific subfolder) with sanitized relative paths and byte sizes so native clients (such as the Cloudyte Android app) can queue whole-drive resumable downloads via HTTP `Range` requests.

- **Method & Route:** `GET /api/accounts/:accountId/manifest`
- **Auth Required:** Yes (account owner or admin; enforces PAT `rootFolderId` confinement)
- **Query Parameters:**
  - `folderId` *(optional)*: Scope manifest to a specific subfolder (relative paths are returned relative to this folder).
  - `maxFiles` *(optional, default `25000`, max `25000`)*: Maximum number of file entries returned.
- **Response (`200 OK`):**
  ```json
  {
    "accountId": "67c1...",
    "accountType": "tgdrive",
    "driveName": "My TG Vault",
    "rootFolderId": "root",
    "generatedAt": "2026-11-24T10:00:00.000Z",
    "truncated": false,
    "totalFolders": 2,
    "totalFiles": 3,
    "totalBytes": 12408,
    "folders": ["Docs", "Photos/2026"],
    "files": [
      {
        "id": "67c2...",
        "name": "trip.jpg",
        "folderPath": "Photos/2026",
        "relativePath": "Photos/2026/trip.jpg",
        "sizeBytes": 4096,
        "mimeType": "image/jpeg",
        "updatedAt": "2026-11-24T09:15:00.000Z",
        "isEncrypted": false,
        "isNote": false
      }
    ]
  }
  ```

### 12.2 Server-Side Whole-Drive Copy & Move
Starts a durable background job (`type: "drive_transfer"`) that replicates the entire folder hierarchy and copies or moves all files from a source drive to a destination drive.
- **TG Drive → TG Drive** uses zero-bandwidth Telegram server-side copy (`ForwardMessages` with `dropAuthor: true`) plus instant `.txt` note cloning, with automatic streaming fallback.
- **Cross-Provider (TG ↔ Google Drive ↔ OneDrive)** streams file-by-file via the transfer queue.
- **Move Safety:** Source files are deleted only after each file is verified at the destination; skipped or failed files remain untouched.
- Progress is visible on both Web and Android via `GET /api/jobs` and `GET /api/jobs/:jobId`.

- **Method & Route:** `POST /api/transfers/drive`
- **Auth Required:** Yes (must own both source and destination accounts)
- **Request Body (JSON):**
  ```json
  {
    "sourceAccountId": "67c1...",
    "targetAccountId": "67c2...",
    "sourceFolderId": "root",
    "targetFolderId": "Backups/OldDrive",
    "isMove": false,
    "conflictStrategy": "skip"
  }
  ```
  - `conflictStrategy`: `"skip"` (default) | `"rename"` | `"overwrite"`
- **Response (`202 Accepted`):**
  ```json
  {
    "success": true,
    "async": true,
    "jobId": "ab12...",
    "status": "queued"
  }
  ```

### 12.3 Multi-Bot Telegram Worker Pool
Configure `TELEGRAM_WORKER_BOT_TOKENS` (comma-, semicolon-, or newline-separated bot tokens) alongside `TELEGRAM_BOT_TOKEN` to add silent worker bots for parallel TG Drive uploads, downloads, thumbnail generation, and transfers:
- **Load Balancing:** Routes heavy MTProto traffic to the least-loaded healthy bot, preferring silent workers while keeping the main bot responsive for interactive commands.
- **`FLOOD_WAIT` Circuit Breaker:** Automatically puts any rate-limited bot on cooldown for its exact Telegram `FLOOD_WAIT` duration and immediately fails over to the next healthy bot.
- **Per-Channel Auto-Routing:** If a worker bot is not an admin in a specific channel/group, the pool marks that worker ineligible for that channel and routes seamlessly to eligible bots or the main bot.
- **Observability:** Safe, token-free pool metrics are exposed in `GET /api/admin/metrics` under `telegramBotPool`.

---

## 13. Temp Drop Area, AI Bridge (MCP / OpenAPI) & Terminal CLI

### 13.1 Temp Spaces (`/api/temp-rooms/*`)
Expiring temporary share & collect spaces supporting either server temp-disk storage or owner-bound Drive storage (`storageMode: "temp_disk" | "drive"`).
- **Create & Manage Spaces (Auth Required):**
  - `POST /api/temp-rooms` — Authenticated users & admins only (`requireAuth`; non-admin users capped at **50 active spaces**). Unauthenticated callers receive `401`.
  - `GET /api/temp-rooms` — Lists the authenticated user's active Temp Spaces.
  - `PATCH /api/temp-rooms/:roomCode`, `DELETE /api/temp-rooms/:roomCode`, `DELETE /api/temp-rooms/:roomCode/files/:fileId` — Authenticated room owner or admin only (`401` if unauthenticated, `403` for non-owners).
- **Visit & Use Shared Link (Optional Auth):**
  - `GET /api/temp-rooms/:roomCode` — Opens a shared Temp Space link (respects `upload_only` file hiding and optional passcode).
  - **Passcode Protection:** Pass `X-Temp-Passcode: <passcode>` header on protected spaces (query-string `?passcode=` is rejected). Successful unlock sets an HMAC-signed `HttpOnly` cookie for subsequent downloads. Passcodes are hashed with async `scrypt` and enforce a **10-minute lockout after 8 failed attempts** per space/IP (`429 RATE_LIMITED`).
  - `POST /api/temp-rooms/:roomCode/upload` — Atomically enforces per-space file count and byte quotas (`findOneAndUpdate` with rollback on provider failure).
  - `GET /api/temp-rooms/:roomCode/files/:fileId/download` — Supports `?preview=1` (safe media/PDF inline sandbox), HTTP `Range`, and forces `attachment` + sandbox CSP on downloads.
  - `GET /api/temp-rooms/:roomCode/zip` — Streams a ZIP archive bounded by per-user/IP download concurrency slots.
  - `POST /api/temp-rooms/:roomCode/files/:fileId/save-to-drive` — Authenticated users can copy any temp-disk file into their own linked drive (checks `MIN_TEMP_FREE_BYTES` headroom).

### 13.2 AI Bridge & MCP Server (`/mcp`, `/api/openapi.json`, `/api/ai/*`)
- **OpenAPI Spec:** `GET /api/openapi.json` (unauthenticated schema describing Bearer-authenticated AI endpoints).
- **MCP Endpoint:** `POST /mcp` (Streamable HTTP JSON-RPC 2.0, authenticated via `Authorization: Bearer <PAT>`). Batch requests are capped at **20 JSON-RPC items** (`400 BAD_REQUEST` if exceeded) and executed sequentially.
- **URL Upload SSRF Protection (`POST /api/ai/upload-from-url/:accountId`):** Resolves DNS before connecting and blocks private, loopback, link-local, multicast, IPv4-mapped IPv6, NAT64, Teredo, 6to4, and non-global IPv6 addresses across redirects.

### 13.3 Terminal CLI (`GET /api/cli/download`)
- Downloads the zero-dependency Node.js 18+ CLI (`cli/cloudyte.mjs`).
- Refuses to send credentials over cleartext `http://` to non-localhost hosts unless `--insecure` is explicitly passed.

### 13.4 Production Security Environment Requirements
- **`MEDIA_SIGNING_SECRET`**: **Required when `NODE_ENV=production`** (server refuses to start if unset; ephemeral CSPRNG secret used in development).
- **`ADMIN_USERNAME` / `ADMIN_PASSWORD`**: Must be explicitly configured to enable Admin Basic Auth (default `admin:password` is disabled outside test mode).
- **`ALLOW_IFRAME_EMBED`**: Set to `"true"` only if embedding Cloudyte inside a trusted iframe (defaults to strict `X-Frame-Options: DENY` and `frame-ancestors 'none'` in production).
