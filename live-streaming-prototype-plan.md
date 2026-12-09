# Live Streaming Prototype: Technical Plan

**Project:** Streamer backend (NestJS, Drizzle, PostgreSQL)
**Scope:** Prototype v0, "create a stream, share a public link, people join"
**Status:** Planning

---

## Table of contents

1. [Goals and non-goals](#1-goals-and-non-goals)
2. [Key decisions](#2-key-decisions)
3. [Architecture](#3-architecture)
4. [Data model](#4-data-model)
5. [API specification](#5-api-specification)
6. [LiveKit integration](#6-livekit-integration)
7. [Security and abuse controls](#7-security-and-abuse-controls)
8. [Backend module layout and code sketches](#8-backend-module-layout-and-code-sketches)
9. [Configuration](#9-configuration)
10. [Local development setup](#10-local-development-setup)
11. [Web client plan](#11-web-client-plan)
12. [Milestones and acceptance criteria](#12-milestones-and-acceptance-criteria)
13. [Testing plan](#13-testing-plan)
14. [Risks and open questions](#14-risks-and-open-questions)
15. [Roadmap after the prototype](#15-roadmap-after-the-prototype)
16. [Appendix: notes on the current codebase](#16-appendix-notes-on-the-current-codebase)

---

## 1. Goals and non-goals

### Goals

- A logged-in user can **create a stream** and receive a **public share link**.
- The streamer can **broadcast from the browser** (camera, microphone, optionally screen share) with no external software.
- **Anyone with the link can watch**, with no account required.
- End-to-end latency of roughly one second (WebRTC).
- The Nest API stays a **control plane**: it handles identity, permissions, metadata and token issuing, and never touches media bytes.

### Non-goals for v0

| Not in v0 | Why |
|---|---|
| Chat | Easy to add next, since LiveKit data channels can carry it |
| Recording / VOD | Separate pipeline (egress, storage, processing) |
| Discovery, search, follows | Needs more than one stream to be meaningful |
| Moderation, bans | Add alongside chat |
| OBS / RTMP ingest | Possible later through LiveKit Ingress, not needed to prove the concept |
| HLS / CDN delivery for very large audiences | Possible later through LiveKit Egress |
| Payments, subscriptions | Far later |

---

## 2. Key decisions

### 2.1 Control plane vs media plane

The API never proxies, stores or transcodes video. It decides **who may do what** and hands out short-lived credentials. A dedicated media server (LiveKit) moves the video. This keeps the Nest service small, stateless and horizontally scalable, and it lets the media layer be swapped or scaled independently.

### 2.2 Media server: LiveKit (WebRTC SFU)

| Option | Latency | Browser publishing | Effort | Verdict |
|---|---|---|---|---|
| **LiveKit (WebRTC)** | about 0.3 to 1 s | Yes, native | Low | **Chosen** |
| RTMP ingest + HLS delivery (MediaMTX, nginx-rtmp, Mux) | 3 to 30 s | No, needs OBS | Medium | Later, for scale |
| Roll your own WebRTC SFU | n/a | Yes | Very high | Rejected |

LiveKit can be self-hosted for free (a single binary or Docker image) or used through LiveKit Cloud's free tier. It has an official Node SDK (`livekit-server-sdk`) and a React component library, which matches this stack.

### 2.3 Viewers are anonymous

Joining requires only the link. Viewer tokens are subscribe-only and carry a random identity plus an optional display name. This is the lowest-friction path for a prototype. The join-token endpoint is designed so an authenticated identity can be attached later without changing the contract.

### 2.4 The slug is the public handle

The share link uses a random, non-sequential slug, for example `https://app.example.com/s/k3m9xq2w7a`. Slugs are generated with a cryptographic RNG so streams cannot be enumerated. The internal `id` (UUID) is used as the LiveKit room name and is never shown in URLs.

### 2.5 Stream state is driven by LiveKit webhooks

The client cannot be trusted to say whether a stream is live. LiveKit calls a signed webhook on your API, and that updates the database.

---

## 3. Architecture

```
                      ┌────────────────────────────┐
                      │         Web client         │
                      │ (Vite + React + LiveKit    │
                      │  components)               │
                      └───────┬──────────────┬─────┘
          REST (JWT / public) │              │ WebRTC (media + data)
                              ▼              ▼
              ┌───────────────────┐     ┌──────────────────┐
              │   Nest API        │     │  LiveKit server  │
              │  (control plane)  │◄────│  (media plane)   │
              │                   │ webhooks (signed)      │
              │ - auth            │────►│                  │
              │ - streams         │ room admin API         │
              │ - token minting   │ (delete room, etc.)    │
              └─────────┬─────────┘     └──────────────────┘
                        │
                        ▼
                 ┌─────────────┐
                 │ PostgreSQL  │
                 └─────────────┘
```

### 3.1 Flow: create a stream

1. The user is authenticated (existing `/auth/token`).
2. Client calls `POST /streams` with a title.
3. API generates a slug, inserts a `streams` row with `status = created`, and returns `{ id, slug, title, shareUrl }`.

### 3.2 Flow: go live (host)

1. The owner opens `/host/:slug`.
2. Client calls `POST /streams/:slug/host-token` (authenticated, owner only).
3. API ensures the LiveKit room exists (with limits), mints a token with publish rights, and returns `{ token, serverUrl }`.
4. Client connects to LiveKit and publishes camera and microphone tracks.
5. LiveKit sends a `track_published` webhook for the host identity. The API sets `status = live` and `startedAt`.

### 3.3 Flow: join (viewer)

1. A viewer opens the public link `/s/:slug`.
2. Client calls `GET /streams/:slug` (public) to get the title, host name and status, and to render the landing state.
3. Client calls `POST /streams/:slug/join-token` (public, throttled) with an optional display name.
4. API refuses if the stream is `ended`; otherwise it returns a subscribe-only token.
5. Client connects to LiveKit. If the host is not yet publishing, the UI shows "waiting for host to start".

### 3.4 Flow: end a stream

1. The owner calls `POST /streams/:slug/end`.
2. API sets `status = ended` and `endedAt`, then calls LiveKit `deleteRoom`, which disconnects everyone.
3. LiveKit's `room_finished` webhook arrives. The handler is idempotent and does nothing because the stream is already ended.

If the host simply closes their tab, LiveKit keeps the room until its empty timeout expires (default several minutes), then fires `room_finished`, and the webhook marks the stream `ended`.

---

## 4. Data model

### 4.1 Table: `streams`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid, PK, default random | Also the LiveKit room name |
| `owner_id` | uuid, FK to `users.id`, `ON DELETE CASCADE`, not null | Streamer |
| `slug` | text, unique, not null | 10 random characters, public handle |
| `title` | text, not null | 1 to 100 chars |
| `status` | enum `created / live / ended`, default `created` | See state machine |
| `created_at` | timestamptz, default now | |
| `started_at` | timestamptz, nullable | First time the host published |
| `ended_at` | timestamptz, nullable | |

Indexes: unique on `slug` (implicit), btree on `owner_id`.

### 4.2 Drizzle schema

```ts
import { pgEnum, pgTable, text, timestamp, uuid, index } from "drizzle-orm/pg-core";

export const streamStatus = pgEnum("stream_status", ["created", "live", "ended"]);

export const streams = pgTable(
  "streams",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    status: streamStatus("status").notNull().default("created"),
    createdAt: at("created_at").notNull().defaultNow(),
    startedAt: at("started_at"),
    endedAt: at("ended_at"),
  },
  (table) => [index("streams_owner_id_idx").on(table.ownerId)],
);

export type Stream = typeof streams.$inferSelect;
```

(`at` is the existing timestamptz helper already defined in `schema.ts`.)

### 4.3 State machine

```
        host publishes first track
created ───────────────────────────► live
   │                                   │
   │ owner ends / room_finished        │ owner ends / room_finished
   ▼                                   ▼
 ended ◄───────────────────────────────┘
```

Rules:

- `ended` is **terminal** in the prototype. To stream again, the user creates a new stream. This avoids reuse of links and stale-state edge cases.
- Transitions are applied with conditional updates (`WHERE status = 'created'` and so on) so webhook retries and races are harmless.
- `startedAt` is set only on the first transition to `live`.

### 4.4 Cleanup of the old schema

Drop the `notes` table and the `Note` type in the same migration (see [milestone M0](#m0-cleanup)).

---

## 5. API specification

All routes are mounted on the existing app. The global auth guard is private by default, so public routes must be marked `@Public()`. Validation uses the existing Zod and `@Body({ schema })` pattern. All times are ISO 8601.

### 5.1 Summary

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/streams` | User | Create a stream |
| GET | `/streams/mine` | User | List the caller's streams (handy for the dashboard) |
| GET | `/streams/:slug` | Public | Public stream info |
| POST | `/streams/:slug/host-token` | Owner | LiveKit token with publish rights |
| POST | `/streams/:slug/join-token` | Public, throttled | LiveKit token, subscribe only |
| POST | `/streams/:slug/end` | Owner | End the stream and disconnect everyone |
| POST | `/livekit/webhook` | LiveKit signature | Drives stream state |

### 5.2 `POST /streams`

Request:

```json
{ "title": "Friday coding session" }
```

Response `201`:

```json
{
  "id": "5b3c…",
  "slug": "k3m9xq2w7a",
  "title": "Friday coding session",
  "status": "created",
  "shareUrl": "https://app.example.com/s/k3m9xq2w7a",
  "createdAt": "2026-12-08T10:00:00.000Z"
}
```

Errors: `400` validation, `401` unauthenticated, `429` if the user already has the maximum number of non-ended streams (prototype limit: 5).

### 5.3 `GET /streams/:slug` (public)

Response `200`:

```json
{
  "slug": "k3m9xq2w7a",
  "title": "Friday coding session",
  "status": "live",
  "host": { "displayName": "ubob" },
  "startedAt": "2026-12-08T10:03:00.000Z"
}
```

Never return `ownerId`, the room name, or the owner's email. Errors: `404` unknown slug.

### 5.4 `POST /streams/:slug/host-token` (owner)

Response `200`:

```json
{ "token": "<livekit-jwt>", "serverUrl": "wss://livekit.example.com" }
```

Behavior:

- `404` if the stream does not exist; `403` if the caller is not the owner; `409` if the stream is `ended`.
- Ensures the room exists with limits (see [6.3](#63-room-options)).
- Token grants: `roomJoin`, `canPublish`, `canSubscribe`, `canPublishData`, scoped to this one room.
- Identity: `host_<ownerId>`. Name: the user's display name or email local part.
- TTL: 2 hours (long enough for a session; the client can refetch).

### 5.5 `POST /streams/:slug/join-token` (public, throttled)

Request (body optional):

```json
{ "displayName": "Alice" }
```

Response `200`:

```json
{ "token": "<livekit-jwt>", "serverUrl": "wss://livekit.example.com" }
```

Behavior:

- `404` unknown slug; `410 Gone` if `ended`.
- Generates a random identity `v_<uuid>` per call. The display name is trimmed, normalized and capped at 32 characters, falling back to `Guest-<4 random chars>`.
- Token grants: `roomJoin`, `canSubscribe: true`, `canPublish: false`, `canPublishData: false` (flip `canPublishData` to true when chat is added).
- TTL: 1 hour.
- Joining while `created` is allowed, so viewers can wait for the host.
- Throttled per IP (for example 20 per minute).

### 5.6 `POST /streams/:slug/end` (owner)

Response `204`.

- `403` if not the owner. Idempotent: ending an already-ended stream returns `204`.
- Order of operations: mark `ended` in the DB first, then call LiveKit `deleteRoom`. If LiveKit is unreachable, the DB state is still correct, join tokens are refused, and the room will expire on its own. Log the failure.

### 5.7 `POST /livekit/webhook`

- Public route with **no auth guard**, authenticated only by LiveKit's signature (see [6.4](#64-webhook-handling)).
- Always return `200` quickly for events you do not care about. Return `401` for an invalid signature.

### 5.8 Error format

Keep Nest's default error shape (`{ statusCode, message, error }`) for consistency with the existing auth endpoints. Document responses in Swagger with `@ApiResponse` as you go, since `/docs` is already working.

---

## 6. LiveKit integration

### 6.1 SDK pieces

From `livekit-server-sdk`:

- `AccessToken`: builds and signs join tokens.
- `RoomServiceClient`: administrative calls (`createRoom`, `deleteRoom`, `listParticipants`).
- `WebhookReceiver`: verifies and parses incoming webhooks.

> Verify method and event names against the version you install. The shapes below match the current v2 SDK as I know it, but I have not checked them against your lockfile.

### 6.2 Token minting

```ts
import { AccessToken } from "livekit-server-sdk";

async mintToken(opts: {
  room: string;
  identity: string;
  name: string;
  canPublish: boolean;
  canPublishData: boolean;
  ttl: string; // e.g. "1h"
}): Promise<string> {
  const at = new AccessToken(this.apiKey, this.apiSecret, {
    identity: opts.identity,
    name: opts.name,
    ttl: opts.ttl,
  });
  at.addGrant({
    roomJoin: true,
    room: opts.room,
    canSubscribe: true,
    canPublish: opts.canPublish,
    canPublishData: opts.canPublishData,
  });
  return at.toJwt(); // async in v2
}
```

### 6.3 Room options

Create the room explicitly when the host asks for a token, so limits are applied rather than relying on auto-creation:

```ts
await this.rooms.createRoom({
  name: stream.id,
  emptyTimeout: 5 * 60,   // seconds with nobody in the room before it closes
  maxParticipants: 200,   // prototype cap, tune later
});
```

`createRoom` on an existing room returns the existing room, so calling it on every host-token request is safe. Note that the room being created does **not** mean the stream is live; that is why "live" is keyed off the host publishing a track (next section) and not `room_started`.

### 6.4 Webhook handling

Configure LiveKit to POST to `https://<api>/livekit/webhook`. Each request carries an `Authorization` header containing a JWT signed with your API secret, whose claims include a hash of the body. Verification **requires the raw request body, byte for byte**. If a JSON body parser runs first and you re-serialize, the hash will not match.

```ts
@Public()
@Post("webhook")
@HttpCode(200)
async webhook(@Req() req: RawBodyRequest, @Headers("authorization") auth: string) {
  let event;
  try {
    event = await this.receiver.receive(req.rawBody.toString("utf8"), auth);
  } catch {
    throw new UnauthorizedException();
  }
  await this.streams.handleLiveKitEvent(event);
}
```

> Action item: confirm how to obtain the raw body under your `NodeAdapter` (Nest's `rawBody: true` option on app creation, or a route-specific raw parser). Settle this in milestone M3 before anything else on the webhook.

Event handling:

| LiveKit event | Condition | Action |
|---|---|---|
| `track_published` | `participant.identity === host_<ownerId>` and stream `created` | `status = live`, set `startedAt` |
| `room_finished` | stream not already `ended` | `status = ended`, set `endedAt` |
| `participant_joined` / `participant_left` | any | Ignored in v0 (optional: log or count viewers) |

All updates are conditional on the current status, so duplicate or out-of-order deliveries are harmless.

---

## 7. Security and abuse controls

### 7.1 Threat summary

| Threat | Mitigation |
|---|---|
| Guessing or enumerating stream links | 10-character slug from a CSPRNG; no sequential ids in URLs |
| A viewer publishing media | Viewer tokens have `canPublish: false`; grants are scoped to one room |
| A non-owner getting a host token | Ownership check on every host action; identity derived from the authenticated user, never from the request body |
| Forged webhooks | Signature verification via `WebhookReceiver`; reject on failure |
| Token reuse across streams | Room name is baked into each token's grant |
| Token theft / long-lived access | Short TTLs (1h viewer, 2h host); minted on demand |
| Join-token flooding | Per-IP throttle on the public endpoint; room `maxParticipants` cap |
| Stream-creation spam | Per-user limit on concurrent non-ended streams |
| Offensive display names / titles | Length caps and trimming now; moderation later |
| Information leakage | Public responses omit `ownerId`, emails and the room name |
| Secrets in the repo | `LIVEKIT_API_SECRET` only in env; never sent to the client |

### 7.2 Notes

- **Slug generation** should use `crypto.randomInt` over a lowercase alphanumeric alphabet (about 36^10, roughly 3.6 x 10^15 combinations). Retry on unique-constraint conflict, and cap the retries.
- **Anyone with the link can watch** by design. If you later want private streams, add a visibility column and require a signed invite or an authenticated viewer.
- **CORS:** the web client origin must be in `CORS_ORIGINS`.
- **Rate limits:** your existing global throttler applies; add tighter `@Throttle` overrides on `join-token` and `POST /streams`.
- **Sign-out and stream ownership:** logging out (`/auth/token/revoke`) does not end a live stream. That is acceptable for the prototype, since the LiveKit token is separate from your refresh token.

---

## 8. Backend module layout and code sketches

### 8.1 Layout

```
src/
  streams/
    streams.module.ts
    streams.controller.ts        // REST endpoints
    streams.service.ts           // business rules, state transitions
    streams.repository.ts        // Drizzle queries
    streams.schemas.ts           // Zod schemas + DTO types
    slug.ts                      // slug generator
  livekit/
    livekit.module.ts
    livekit.service.ts           // token minting, room admin, webhook verify
    livekit.webhook.controller.ts
```

`StreamsModule` imports `UsersModule` (for the owner's display name) and `LiveKitModule`. `LiveKitModule` has no dependency on streams, which keeps the media integration swappable.

### 8.2 Slug generator

```ts
import { randomInt } from "node:crypto";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function generateSlug(length = 10): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += ALPHABET[randomInt(ALPHABET.length)];
  }
  return out;
}
```

### 8.3 Zod schemas

```ts
import { z } from "zod";

export const createStreamSchema = z.object({
  title: z.string().trim().min(1).max(100),
});
export type CreateStreamDto = z.infer<typeof createStreamSchema>;

export const joinTokenSchema = z.object({
  displayName: z.string().trim().min(1).max(32).optional(),
});
export type JoinTokenDto = z.infer<typeof joinTokenSchema>;
```

### 8.4 Repository outline

```ts
@Injectable()
export class StreamsRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  async create(ownerId: string, slug: string, title: string): Promise<Stream | null> {
    const [row] = await this.db
      .insert(streams)
      .values({ ownerId, slug, title })
      .onConflictDoNothing({ target: streams.slug })
      .returning();
    return row ?? null; // null => slug collision, caller retries
  }

  findBySlug(slug: string) { /* select ... where slug = ? */ }
  countActiveByOwner(ownerId: string) { /* count where status != 'ended' */ }

  // Conditional transitions (return true if a row changed)
  markLive(id: string) {
    // update streams set status='live', started_at=now()
    // where id=? and status='created'
  }
  markEnded(id: string) {
    // update streams set status='ended', ended_at=now()
    // where id=? and status != 'ended'
  }
}
```

### 8.5 Service rules

```ts
async create(user: User, title: string) {
  if ((await this.repo.countActiveByOwner(user.id)) >= MAX_ACTIVE_STREAMS) {
    throw new HttpException("Too many active streams", 429);
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await this.repo.create(user.id, generateSlug(), title);
    if (row) return this.toOwnerView(row);
  }
  throw new InternalServerErrorException("Could not allocate a stream link");
}

async hostToken(user: User, slug: string) {
  const stream = await this.requireOwned(user, slug);       // 404 / 403
  if (stream.status === "ended") throw new ConflictException("Stream has ended");
  await this.livekit.ensureRoom(stream.id);
  const token = await this.livekit.mintToken({
    room: stream.id,
    identity: `host_${user.id}`,
    name: user.email.split("@")[0],
    canPublish: true,
    canPublishData: true,
    ttl: "2h",
  });
  return { token, serverUrl: this.livekit.publicUrl };
}

async joinToken(slug: string, displayName?: string) {
  const stream = await this.repo.findBySlug(slug);
  if (!stream) throw new NotFoundException();
  if (stream.status === "ended") throw new GoneException("Stream has ended");
  const identity = `v_${randomUUID()}`;
  const token = await this.livekit.mintToken({
    room: stream.id,
    identity,
    name: displayName ?? `Guest-${identity.slice(2, 6)}`,
    canPublish: false,
    canPublishData: false,
    ttl: "1h",
  });
  return { token, serverUrl: this.livekit.publicUrl };
}

async end(user: User, slug: string) {
  const stream = await this.requireOwned(user, slug);
  await this.repo.markEnded(stream.id);                      // DB first
  await this.livekit.deleteRoom(stream.id).catch((e) => this.logger.warn(e));
}
```

### 8.6 Wiring the webhook state changes

```ts
async handleLiveKitEvent(event: WebhookEvent) {
  const roomName = event.room?.name;
  if (!roomName) return;
  const stream = await this.repo.findById(roomName);
  if (!stream) return;

  switch (event.event) {
    case "track_published":
      if (event.participant?.identity === `host_${stream.ownerId}`) {
        await this.repo.markLive(stream.id);
      }
      break;
    case "room_finished":
      await this.repo.markEnded(stream.id);
      break;
  }
}
```

---

## 9. Configuration

Add to `envSchema` in `config.ts`:

```ts
LIVEKIT_URL: z.string().min(1),          // public ws(s):// URL clients connect to
LIVEKIT_API_KEY: z.string().min(1),
LIVEKIT_API_SECRET: z.string().min(32),
APP_URL: z.url(),                        // used to build shareUrl (already added for password reset)
```

Notes:

- `RoomServiceClient` expects an HTTP(S) host. Derive it from the WebSocket URL (`ws://` to `http://`, `wss://` to `https://`) rather than adding a second variable, unless the server is reachable at a different internal address, in which case add `LIVEKIT_API_URL`.
- `shareUrl` is `${APP_URL}/s/${slug}`, so `APP_URL` must be the **web client's** origin. Confirm its current default still makes sense now that there is a separate frontend.

Example `.env` for local development:

```
PORT=3001
APP_URL=http://localhost:5173
CORS_ORIGINS=http://localhost:5173
LIVEKIT_URL=ws://localhost:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=<at least 32 characters, same as the LiveKit server config>
```

---

## 10. Local development setup

### 10.1 Run LiveKit

Create `livekit.yaml`:

```yaml
port: 7880
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 50100
  use_external_ip: false
keys:
  devkey: replace-with-a-secret-of-at-least-32-characters
webhook:
  api_key: devkey
  urls:
    - http://localhost:3001/livekit/webhook
```

Run it with Docker. On Linux, host networking is the simplest way to let the container reach your API on `localhost:3001`:

```bash
docker run --rm --network host \
  -v "$PWD/livekit.yaml:/livekit.yaml" \
  livekit/livekit-server --config /livekit.yaml
```

(Without host networking, publish ports `7880`, `7881` and the UDP range, and point the webhook URL at `http://host.docker.internal:3001/...` with `--add-host=host.docker.internal:host-gateway`.)

Alternatively, `livekit-server --dev` runs with built-in dev keys (`devkey` / `secret`), but you will need a config file anyway for webhooks, and newer versions can warn about short secrets.

### 10.2 Run the API

```bash
pnpm install livekit-server-sdk
# add env vars, run the migration, then:
pnpm start:dev
```

### 10.3 Smoke test without a frontend

1. Log in (`POST /auth/token`) and note the access token.
2. `POST /streams` with a title; note the `slug`.
3. `POST /streams/:slug/host-token`; decode the JWT at jwt.io and confirm the grants (room, `canPublish: true`).
4. `POST /streams/:slug/join-token`; confirm `canPublish: false`.
5. Use LiveKit's hosted "connection test" or its meet example with the returned token and URL to confirm a real connection.

### 10.4 Testing across devices

Browsers only allow camera and microphone on `https://` or `localhost`. To test from a phone, use a tunnel (cloudflared or ngrok) for the web client **and** make sure LiveKit's UDP ports are reachable, or use LiveKit Cloud for that test.

---

## 11. Web client plan

A deliberately small Vite and React app, separate from the backend repo.

### 11.1 Stack

- Vite, React, TypeScript
- `livekit-client` and `@livekit/components-react` (plus `@livekit/components-styles`)
- A fetch wrapper for your API, plus a minimal login screen that stores the access token in memory (the refresh flow can come later)

### 11.2 Routes

| Route | Who | Behavior |
|---|---|---|
| `/login` | Anyone | Email and password, calls `/auth/token` |
| `/` | Logged in | Create a stream (title), list your streams, copy the share link |
| `/host/:slug` | Owner | Fetch host token, `LiveKitRoom` with `video` and `audio` enabled, device pickers, an **End stream** button |
| `/s/:slug` | Public | Fetch stream info and join token, `LiveKitRoom` with `video={false} audio={false}`, render the host's tracks |

### 11.3 Viewer states to handle

| State | UI |
|---|---|
| Loading | Spinner |
| `404` | "Stream not found" |
| `ended` or `410` | "This stream has ended" |
| `created` / host not publishing | "Waiting for the host to start", and keep the room connected so playback starts automatically |
| `live` | Video, plus a viewer count if available |
| Disconnected | "Connection lost", with a retry button |

### 11.4 Host controls (v0)

Camera on/off, microphone mute, optional screen share, device selection, and End stream (calls `POST /streams/:slug/end`, then navigates home).

---

## 12. Milestones and acceptance criteria

### M0: Cleanup

- Delete `src/notes/`, remove `NotesModule` from `app.module.ts`.
- Remove the `notes` table and `Note` type from `schema.ts`.
- Generate and apply the migration.

**Done when:** the app boots, `/docs` has no notes endpoints, and auth endpoints still work.

### M1: Streams data and CRUD

- Add the `streams` table and migration.
- `StreamsModule` with `POST /streams`, `GET /streams/mine`, `GET /streams/:slug` (public).
- Slug generator with collision retry; active-stream limit.

**Done when:** a logged-in user creates a stream and anyone can fetch its public info by slug; the response never leaks `ownerId`.

### M2: LiveKit token service

- Add the `livekit-server-sdk` dependency and env vars.
- `LiveKitService` (`mintToken`, `ensureRoom`, `deleteRoom`).
- `host-token`, `join-token` and `end` endpoints with the ownership and status rules.

**Done when:** tokens decode to the expected grants, non-owners get `403`, and `ended` streams refuse new tokens.

### M3: Webhook and state sync

- Resolve the raw-body question first.
- `POST /livekit/webhook` with signature verification.
- `track_published` leads to `live`; `room_finished` leads to `ended`.

**Done when:** a real publisher flips the stream to `live`, closing the host's tab eventually flips it to `ended`, and a request with a bad signature gets `401`.

### M4: Web client

- Login, create page, host page and public viewer page.

**Done when:** two different browsers (or one browser plus a phone) complete the full flow: host broadcasts, the viewer opens the shared link and sees and hears the stream.

### M5: Hardening

- Throttles on public and creation endpoints, input limits, Swagger documentation, logging of webhook and LiveKit failures.
- Basic tests (section 13).

**Done when:** the abuse controls in section 7 are in place and the test suite passes in CI.

---

## 13. Testing plan

### 13.1 Unit

- `generateSlug`: length, alphabet, and (statistically) no repeats across many calls.
- Token minting: decode the JWT and assert the grants, TTL and room scoping for host and viewer.
- State transitions: `markLive` and `markEnded` change rows only from the allowed states, and are idempotent.
- Service rules: ownership (`403`), ended streams (`409` and `410`), and the active-stream limit.

### 13.2 Integration / e2e (Nest test app, real Postgres, mocked LiveKit client)

- Create, fetch, host-token, join-token and end happy path.
- Public endpoints work without auth; owner endpoints reject anonymous and non-owner callers.
- Webhook: valid signature updates state; invalid signature returns `401`; duplicate events are harmless; unknown rooms are ignored.

### 13.3 Manual

- Two-browser live test.
- Host refresh mid-stream (should resume publishing, with the stream staying `live`).
- Host closes the tab (stream ends after the room's empty timeout).
- Viewer opens the link before the host starts.
- 20 or more concurrent viewers on a modest machine, to get a feel for the load.

---

## 14. Risks and open questions

| # | Item | Notes / decision needed |
|---|---|---|
| 1 | **Webhook raw body under `NodeAdapter`** | Must be solved for signature verification; spike this at the start of M3 |
| 2 | **Self-host vs LiveKit Cloud** | Self-hosting needs open UDP ports and a TURN story for restrictive networks; Cloud's free tier is easier for demos |
| 3 | **Audience size ceiling** | WebRTC via an SFU works well to hundreds of viewers per room on one node; thousands needs multiple nodes or an HLS egress path |
| 4 | **Host reconnects** | If the host drops and returns within the empty timeout, the stream stays `live`; decide whether a longer disconnect should show a "host disconnected" state to viewers |
| 5 | **Anonymous viewers** | Easy to abuse once chat exists; plan an optional sign-in tier before enabling chat |
| 6 | **Share link and privacy** | Anyone with the link can watch, and links can be forwarded; fine for a prototype, but decide on private or unlisted modes later |
| 7 | **`ended` is terminal** | Simple, but users may expect to resume the same link; revisit with product input |
| 8 | **Mobile browsers** | iOS Safari handles WebRTC well but has autoplay and permission quirks; test early |
| 9 | **Cost model** | LiveKit Cloud bills by participant-minutes and bandwidth; self-hosted cost is mostly egress bandwidth |
| 10 | **SDK version drift** | Event names and method signatures in this plan should be verified against the installed `livekit-server-sdk` version |

---

## 15. Roadmap after the prototype

1. **Chat:** LiveKit data channels or a Nest WebSocket gateway (with Redis pub/sub for multiple instances), rate limits, slow mode, ban and mute.
2. **Viewer identity:** optional sign-in; badge the host; per-user moderation.
3. **Discovery:** public live-now list, channels and handles, follows, notifications when a followed channel goes live.
4. **Recording and VOD:** LiveKit Egress to storage, then an HLS ladder and a playback endpoint (the original VOD plan).
5. **Scale path:** HLS or low-latency HLS egress for large audiences behind a CDN, with WebRTC kept for the host and for small interactive rooms.
6. **Ingest options:** RTMP and WHIP ingress so streamers can use OBS.
7. **Moderation and trust and safety:** reporting, content policy, automated checks.
8. **Observability:** structured logs, metrics (concurrent streams, viewers, token mint rate), alerting on webhook failures.
9. **Monetization:** subscriptions, tips and ads, much later.

---

## 16. Appendix: notes on the current codebase

Things noticed while reading the source that are worth fixing before or alongside this work:

1. **`jsonb` import:** `database/schema.ts` imports `jsonb` from `drizzle-orm/cockroach-core`. For PostgreSQL it should come from `drizzle-orm/pg-core`.
2. **Refresh-token revocation:** `revokeUserRefreshTokens` must filter on `refreshTokens.userId`, not `refreshTokens.id`. It matters for password change and reset, which log the user out everywhere.
3. **Index definitions in `schema.ts`:** `refresh_tokens_family_expires_at_idx` is declared on `familyId` rather than `familyExpiresAt`; and any notes index disappears with M0.
4. **Naming collision:** the library exports a `PasswordResetService`; keep the local recovery service named `AccountRecoveryService` to avoid wrong auto-imports.
5. **Auth defaults:** the global guard is private by default, so every new public route (`GET /streams/:slug`, `join-token`, the webhook) needs `@Public()`. Forgetting it produces confusing `401`s on the share link.
6. **Webhook route and throttling:** consider excluding `/livekit/webhook` from the per-IP throttler (LiveKit calls from a single IP, and bursts are normal).
