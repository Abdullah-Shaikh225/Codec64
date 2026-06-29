# Codec64 — SaaS & Video Carrier Upgrade Specification

**Version**: 2.0 | **Author**: Abdullah Shaikh | **Last Updated**: 2026-06-08

This document is the single source of truth for upgrading Codec64 from a local-only image encoder into a full SaaS platform with **video encoding**, **user authentication**, and a **privacy-first personal dashboard**.

---

## Table of Contents

1. [Architecture & Privacy Guarantees](#1-architecture--privacy-guarantees)
2. [Carrier PNG Format v2](#2-carrier-png-format-v2)
3. [Feature 1: Video Encoding & Decoding](#3-feature-1-video-encoding--decoding)
4. [Feature 2: SaaS Authentication](#4-feature-2-saas-authentication)
5. [Feature 3: Personal Dashboard](#5-feature-3-personal-dashboard)
6. [Critical Issues & Required Fixes](#6-critical-issues--required-fixes)
7. [Codebase Blockers for Video Support](#7-codebase-blockers-for-video-support)
8. [New Feature Ideas](#8-new-feature-ideas)
9. [Implementation Roadmap](#9-implementation-roadmap)

---

## 1. Architecture & Privacy Guarantees

Codec64's core promise is **absolute privacy**. All encoding, decoding, and encryption happens 100% client-side inside the browser. The server never sees the original file.

### High-Level Data Flow

```mermaid
graph TD
    A["User Video/Image File"] -->|"FileReader API (ArrayBuffer)"| B["Browser Memory"]
    C["User Password (optional)"] -->|"PBKDF2 + Random Salt"| D["AES-GCM-256 Encrypter"]
    B --> D
    D -->|"Encrypted Payload"| E["Carrier PNG Builder (v2 Format)"]
    F["Carrier Image (thumbnail or blank)"] --> E
    E -->|"Secret Carrier PNG"| G["User Download"]
    E -->|"Secret Carrier PNG"| H{"Save to Dashboard?"}
    H -->|Yes| I["Upload to Supabase Storage"]
    H -->|No| J["Discard from Memory"]
    I --> K[("Supabase DB + S3 Bucket")]
```

### Privacy Guarantees

| Guarantee | Description |
|-----------|-------------|
| **Zero Raw Media Storage** | Original files exist only in browser RAM (`ArrayBuffer`/`Blob`). They are destroyed when the page closes. |
| **Zero-Knowledge Encryption** | Keys are derived client-side from user passwords via PBKDF2 with a **random salt**. Passwords never touch the server. |
| **Server-Side Ignorance** | The server stores only the carrier PNG (which contains encrypted/encoded data). Without the password, it is mathematically impossible to extract the original. |
| **No Tracking of Content** | Google Analytics tracks feature usage (encode/decode clicks), never file contents. |

---

## 2. Carrier PNG Format v2

> **Why v2?** The current v1 format has no way to distinguish image payloads from video payloads. The decoder will reject video data as "corrupted." v2 adds a version byte, payload type, MIME metadata, and encryption flag.

### Binary Layout

```
┌─────────────────────────────────────────────────────┐
│  Valid PNG (IHDR + IDAT + IEND)                     │
├─────────────────────────────────────────────────────┤
│  B64CODEC::START\x00          (16 bytes — marker)   │
│  Version byte                 (1 byte  — 0x02)      │
│  Payload type                 (1 byte  — see below) │
│  MIME string length           (4 bytes — big-endian) │
│  MIME string                  (N bytes — e.g. "video/mp4") │
│  Encryption flag              (1 byte  — 0x00=plain, 0x01=encrypted) │
│  Payload length               (4 bytes — big-endian) │
│  Payload data                 (N bytes — base64 or encrypted bytes) │
└─────────────────────────────────────────────────────┘
```

**Payload type values:**
- `0x01` = Image
- `0x02` = Video

### Backward Compatibility

v1 files write a 4-byte length immediately after the marker. In v2, the first byte after the marker is the version (`0x02`). The decoder detects the version:
- If byte = `0x01` or `0x02` → treat as v2 (read structured header)
- If byte is a large number → treat as v1 (legacy 4-byte length, assume image)

---

## 3. Feature 1: Video Encoding & Decoding

### 3.1 Encoding Flow

```
Upload Video → FileReader(ArrayBuffer) → [Optional: AES-GCM Encrypt] → Base64 Encode → Build v2 Carrier PNG → Download
```

**Step-by-step:**

1. **File Upload**: User selects a video file (MP4, WebM, MOV). Max size: **15 MB** (enforced client-side with clear error messaging).
2. **Thumbnail Extraction**: Use `<video>` + `<canvas>` to capture the first visible frame. This frame becomes the carrier PNG image (instead of a blank 8×8 square), giving the output a meaningful visual preview.
3. **Binary Read**: `FileReader.readAsArrayBuffer()` loads the video into browser memory.
4. **Encryption** (if password set):
   - Generate a **random 16-byte salt** via `crypto.getRandomValues()`
   - Derive a 256-bit key using PBKDF2 (100,000 iterations, SHA-256)
   - Generate a **random 12-byte IV**
   - Encrypt with AES-GCM-256
   - Prepend `[salt (16B) + IV (12B)]` to the ciphertext
5. **Base64 Encode**: Convert the encrypted (or raw) bytes to a Base64 string.
6. **Carrier PNG Assembly**: Build the carrier using the v2 binary format (see Section 2).
7. **Output**: Trigger download as `codec64-carrier.png`.

### 3.2 Decoding Flow

```
Upload Carrier PNG → Scan for marker → Detect v2 header → Extract payload → [Decrypt] → Detect MIME → Render <video> or <img>
```

**Step-by-step:**

1. **Scan**: Search entire byte array for `B64CODEC::START\x00` marker.
2. **Version Check**: Read version byte. If v2, read structured header (type, MIME, encryption flag, length). If v1, fall back to legacy behavior.
3. **Extract**: Slice the payload using the length from the header.
4. **Decrypt** (if encrypted): Prompt for password, extract salt+IV from prepended bytes, derive key, decrypt via AES-GCM.
5. **Restore**: Base64-decode back to binary, create a `Blob` with the stored MIME type, generate an object URL.
6. **Render**:
   - If payload type = image → render in `<img>` tag (existing behavior)
   - If payload type = video → render in `<video>` tag with playback controls + download button

### 3.3 UX Requirements for Video

| Element | Spec |
|---------|------|
| **Progress Bar** | Determinate progress bar showing: Reading → Encrypting → Building → Done. Updated via `requestAnimationFrame`. |
| **File Size Warning** | Show at >5MB: "Large file — encoding may take 10-15 seconds." Block at >15MB: "File too large for browser encoding." |
| **Memory Cleanup** | `URL.revokeObjectURL()` on every blob after use. Add `beforeunload` listener to clean up lingering blobs. |
| **Error Recovery** | If encoding fails mid-process, show a retry button with the file still in memory (don't force re-upload). |

---

## 4. Feature 2: SaaS Authentication

### Technology Stack

- **Provider**: Supabase Auth (client-side JS SDK)
- **Methods**: Email/Password + Google OAuth 2.0
- **Session**: JWT stored in `localStorage`, auto-refreshed by Supabase SDK
- **Email Verification**: Required before dashboard access (prevents spam accounts)

### Auth UI Design

- Glassmorphism card (`backdrop-filter: blur(16px)`) matching Codec64's dark theme
- Teal accent gradients (`#6affdb` → `#a08fff`)
- Toggle between Login/Signup without page reload
- Password strength indicator (min 8 chars, must contain number + letter)
- "Forgot Password" flow via Supabase magic link

### Session Management

| Scenario | Behavior |
|----------|----------|
| Valid session | Auto-redirect to dashboard, show user avatar in header |
| Expired session | Redirect to login, show "Session expired" toast |
| Logout | Clear `localStorage`, redirect to home |
| No account | All encode/decode features work without login. Dashboard requires auth. |

---

## 5. Feature 3: Personal Dashboard

### Storage Architecture

> **Important Change**: The original spec stored carrier PNGs as `TEXT` in PostgreSQL. This will not scale for video carriers (10-20MB of Base64). The revised approach uses **Supabase Storage (S3 bucket)** for file storage and PostgreSQL for metadata only.

### Database Schema

```sql
-- User profiles (linked to Supabase Auth)
CREATE TABLE public.profiles (
    id UUID REFERENCES auth.users(id) ON DELETE CASCADE PRIMARY KEY,
    display_name TEXT,
    avatar_url TEXT,
    storage_used BIGINT DEFAULT 0,          -- bytes used across all files
    storage_limit BIGINT DEFAULT 104857600, -- 100MB free tier
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Saved carrier files (metadata only — actual file in S3)
CREATE TABLE public.saved_codes (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    file_size INT NOT NULL,
    payload_type VARCHAR(10) NOT NULL,       -- 'image' or 'video'
    original_mime VARCHAR(100) NOT NULL,      -- e.g. 'video/mp4'
    storage_path TEXT NOT NULL,               -- S3 path: 'carriers/{user_id}/{id}.png'
    is_encrypted BOOLEAN DEFAULT false,
    checksum VARCHAR(64),                     -- SHA-256 of original file for integrity
    created_at TIMESTAMPTZ DEFAULT now()
);

-- Row Level Security: users can only access their own files
ALTER TABLE public.saved_codes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users see own files" ON public.saved_codes
    FOR ALL USING (auth.uid() = user_id);

-- Indexes
CREATE INDEX idx_saved_codes_user ON public.saved_codes(user_id);
CREATE INDEX idx_saved_codes_created ON public.saved_codes(created_at DESC);
```

### Storage Quotas

| Tier | Storage Limit | Max Files | Max File Size |
|------|--------------|-----------|---------------|
| Free | 100 MB | 50 | 15 MB |
| Pro (future) | 1 GB | 500 | 50 MB |

### Dashboard UI Features

- **Grid Gallery**: Cards showing carrier PNG thumbnails, file name, type badge (🖼️ Image / 🎬 Video), date, size
- **Quick Decode**: Click a card → payload is fetched from S3, decoded client-side, rendered inline. Password prompt if encrypted.
- **Shareable Links**: Generate a `codec64.vercel.app/decode?id=abc123` link. Recipient decodes client-side (password still required if encrypted).
- **Delete**: Permanent removal from S3 + database. Updates `storage_used` counter.
- **Search & Filter**: Filter by type (image/video), sort by date/size

---

## 6. Critical Issues & Required Fixes

These **must** be resolved before any new features are built:

### 🔴 Issue 1: Hardcoded Crypto Salt

**File**: `static/js/crypto.js` line 31
**Problem**: `salt: enc.encode('codec64-secure-salt')` — every user with the same password gets the same encryption key. This is a security vulnerability.
**Fix**: Generate a random 16-byte salt per encryption, prepend it to the ciphertext, and extract it during decryption.

```diff
- salt: enc.encode('codec64-secure-salt'),
+ salt: salt, // random 16-byte Uint8Array, passed as parameter
```

### 🔴 Issue 2: No Payload Type in Carrier Format

**Problem**: The v1 carrier format has no field to indicate whether the embedded data is an image or video.
**Fix**: Implement the v2 carrier format (Section 2). The decoder must detect v1 vs v2 and handle both.

### 🔴 Issue 3: Database Won't Scale for Video

**Problem**: Storing 10-20MB Base64 strings in PostgreSQL `TEXT` columns will be extremely slow and hit row-size limits.
**Fix**: Use Supabase Storage (S3) for carrier files. Store only a `storage_path` reference in the database.

### 🔴 Issue 4: No Rate Limiting or Quotas

**Problem**: Without quotas, a single user could flood the database with hundreds of large files.
**Fix**: Implement `storage_used` / `storage_limit` in the profiles table. Check before every upload. Enforce via RLS policies + client-side validation.

---

## 7. Codebase Blockers for Video Support

These are existing code issues that will **break** when video payloads are introduced:

### Blocker 1: Decoder Rejects Non-Image Data

**File**: `static/js/decoder.js` line 183
```javascript
if (!dataUrl.startsWith('data:image/')) {
    throw new Error('Hidden data was found but appears corrupted.');
}
```
**Fix**: Accept both `data:image/` and `data:video/` prefixes. For v2 payloads, use the MIME type from the carrier header instead of sniffing.

### Blocker 2: Decoder Renders Only to `<img>`

**File**: `static/js/decoder.js` line 313
**Problem**: `renderDecoded()` always creates an `<img>` element. Video needs `<video>`.
**Fix**: Branch on MIME type — if `video/*`, create a `<video>` element with `controls`, `autoplay`, and a download button.

### Blocker 3: PNG Reader Rejects Non-Data-URL Payloads

**File**: `static/js/pngHandler.js` line 113
```javascript
if (result.startsWith('data:') || result.startsWith('{')) return result;
```
**Fix**: For v2 format, the reader should use the structured header instead of sniffing the payload prefix.

### Blocker 4: Encoder File Input Rejects Video

**File**: `app.html` line 864
```html
<input type="file" accept=".jpg,.jpeg,.png" ...>
```
**Fix**: Add video MIME types: `accept=".jpg,.jpeg,.png,.mp4,.webm,.mov,video/*"`

### Blocker 5: Encoder Applies Image Resize to All Files

**File**: `static/js/encoder.js` line 104
**Problem**: `MAX_PX = 1280` resizes all uploads via canvas. Video files must be encoded as raw binary without any canvas processing.
**Fix**: Detect file type. If video, skip the canvas pipeline entirely and read the raw `ArrayBuffer`.

### Blocker 6: Blob URL Memory Leaks

**Files**: `decoder.js`, `ui.js`
**Problem**: Not all `URL.createObjectURL()` calls have corresponding `revokeObjectURL()`. Video blobs are much larger and will cause noticeable memory bloat.
**Fix**: Add a cleanup registry and `beforeunload` listener. Revoke all active blob URLs on page unload.

---

## 8. New Feature Ideas

### 🚀 Priority Features

#### A. Shareable Decode Links
Generate links like `codec64.vercel.app/decode?id=abc123`. The carrier is fetched from S3, decoded client-side. Password still required if encrypted. **This is the #1 SaaS growth driver** — it turns Codec64 from a solo tool into a sharing platform.

#### B. Video Thumbnail as Carrier Image
Extract the first frame of the uploaded video using `<video>` + `<canvas>`. Use this frame as the visible carrier PNG instead of a blank 8×8 square. The carrier looks like a blurred screenshot of the video while the actual video is hidden in the appended bytes.

#### C. Self-Destructing Files
Users can set expiration rules when saving to dashboard:
- **View limit**: Delete after N views (1, 5, 10)
- **Time limit**: Delete after N hours/days (1h, 24h, 7d, 30d)

Enforced via a Supabase Edge Function cron job that runs every hour.

#### D. File Integrity Checksum
Compute SHA-256 of the original file before encoding. Store the hash inside the carrier payload. On decode, recompute the hash and show:
- ✅ **Verified** — file matches original
- ⚠️ **Modified** — file has been tampered with

#### E. Batch Encoding
Upload multiple images/videos at once. Encode each into a carrier PNG. Download all as a ZIP file (using JSZip library). Show a progress bar per file.

### 🔮 Future / Premium Features

#### F. PWA Support
Add `manifest.json` and a service worker. Users can install Codec64 to their home screen and use it offline. Core encode/decode is already 100% client-side, so offline support is natural.

#### G. Developer API (Premium Tier)
```
POST /api/v1/encode   { file: <base64>, password?: <string> }
→ { carrier_png: <base64>, id: <uuid> }

POST /api/v1/decode   { carrier_png: <base64>, password?: <string> }
→ { file: <base64>, mime: <string> }
```
Rate-limited, API-key authenticated. Monetization opportunity.

#### H. Admin Analytics Dashboard
Internal dashboard showing:
- Total encodes/decodes per day
- Image vs video split
- Encrypted vs normal split
- Storage usage trends
- User retention metrics

---

## 9. Implementation Roadmap

### Phase 1: Core Video Engine (Week 1)
- [ ] Implement v2 carrier PNG format in `pngHandler.js`
- [ ] Build video `FileReader` + Base64 pipeline in new `videoEncoder.js`
- [ ] Fix `crypto.js` to use random salt
- [ ] Update `decoder.js` to handle video payloads + `<video>` rendering
- [ ] Update `app.html` file inputs to accept video types
- [ ] Add video thumbnail extraction for carrier image
- [ ] Add progress bar UI for long encoding operations
- [ ] Add 15MB file size limit with clear error UX

### Phase 2: Authentication (Week 2)
- [ ] Set up Supabase project (Auth + Database + Storage)
- [ ] Create `auth.html` page with Login/Signup UI
- [ ] Integrate Supabase Auth JS SDK
- [ ] Add email verification flow
- [ ] Add Google OAuth
- [ ] Add session persistence + header avatar
- [ ] Add logout flow

### Phase 3: Dashboard (Week 3)
- [ ] Create `dashboard.html` page
- [ ] Implement SQL schema + RLS policies
- [ ] Build "Save to Dashboard" flow (upload carrier to S3)
- [ ] Build dashboard grid gallery UI
- [ ] Implement Quick Decode from dashboard
- [ ] Add delete functionality
- [ ] Implement storage quota system (100MB free)
- [ ] Add shareable decode links

### Phase 4: Polish (Week 4)
- [ ] Update "How It Works" guide for video
- [ ] Add batch encoding
- [ ] Add file integrity checksum
- [ ] Mobile-responsive testing
- [ ] Performance profiling for large files
- [ ] Blob URL memory leak audit
- [ ] SEO updates for new pages
- [ ] Deploy to production

---

*Built by Abdullah Shaikh. Spec generated with Antigravity.*
