# Codec64 — Suggestions, Gaps & New Feature Ideas

After a deep review of the full codebase ([app.html](file:///d:/codec64/app.html), [encoder.js](file:///d:/codec64/static/js/encoder.js), [decoder.js](file:///d:/codec64/static/js/decoder.js), [pngHandler.js](file:///d:/codec64/static/js/pngHandler.js), [crypto.js](file:///d:/codec64/static/js/crypto.js), [ui.js](file:///d:/codec64/static/js/ui.js), [converter.js](file:///d:/codec64/static/js/converter.js)) and the [README.md](file:///d:/codec64/README.md) spec, here are my findings organized into three categories:

1. **Gaps in the current README spec** — things missing or underspecified
2. **Issues in the existing codebase** that will cause problems when adding video support
3. **New feature ideas** to make this a stronger SaaS product

---

## 1. Gaps & Missing Details in the README Spec

### 🔴 Critical Gaps

| # | Gap | Why It Matters |
|---|-----|----------------|
| 1 | **No payload type marker** in the carrier PNG format | The current PNG carrier format (`B64CODEC::START\x00` + 4-byte length + payload) has **no way to tell if the embedded data is an image or a video**. The decoder currently hardcodes `data:image/` validation ([decoder.js:183](file:///d:/codec64/static/js/decoder.js#L183)). When video payloads are added, the decoder will reject them as "corrupted." We need a **type byte** or **header** in the payload structure. |
| 2 | **Fixed salt in crypto.js** | The current [crypto.js](file:///d:/codec64/static/js/crypto.js#L31) uses a **hardcoded salt** (`'codec64-secure-salt'`) for PBKDF2 key derivation. This means two users with the same password will derive the exact same encryption key. The README spec mentions "random 16-byte salt" but the code doesn't do this. This **must** be fixed before going SaaS. |
| 3 | **No Supabase Storage plan** | The README says `encoded_data TEXT` stores the Base64 carrier PNG in PostgreSQL. Video carriers can easily be **10-20MB of Base64 text** (~13-26MB after encoding). PostgreSQL's `TEXT` type technically supports this, but it's extremely slow for queries and will hit **Supabase's free-tier row size limits**. We should use **Supabase Storage (S3 bucket)** for the actual file and store only a URL reference in the database. |
| 4 | **No rate limiting or quota system** | The spec has no mention of how many files a user can store, or any abuse prevention. A free user could flood the database with hundreds of large video carriers. |

### 🟡 Important Missing Details

| # | Gap | Suggestion |
|---|-----|------------|
| 5 | **No file type metadata in carrier** | When decoding a video, we need to know the original MIME type (MP4 vs WebM vs MOV) to reconstruct the correct `Blob`. The carrier should store this metadata. |
| 6 | **No progress indicator spec for video** | Image encoding is near-instant (<1s). Video encoding (read + encrypt + base64 + carrier build) for a 10MB file could take **5-15 seconds**. The README mentions "progress bars" but doesn't specify the UX pattern (determinate bar, spinner, step indicator, etc.). |
| 7 | **No error recovery / retry spec** | What happens if the browser tab crashes during a 10MB encode? There's no session draft/save mechanism. |
| 8 | **No "How It Works" update** | The [howItWorksView](file:///d:/codec64/app.html#L338) guide section only mentions images. It needs a video section. |
| 9 | **No email verification flow** | The auth spec mentions Email/Password signup but doesn't mention email verification, which is essential for preventing spam accounts. |
| 10 | **No logout / session management** | The spec doesn't detail how users log out, how sessions expire, or what happens to the dashboard when a session is invalid. |

---

## 2. Issues in the Existing Codebase

These are things that **already exist** in the code and need attention before adding video support:

### 🔴 Will Break Video Support

| # | Issue | File | Details |
|---|-------|------|---------|
| 1 | **Decoder hardcodes `data:image/` check** | [decoder.js:183](file:///d:/codec64/static/js/decoder.js#L183) | `if (!dataUrl.startsWith('data:image/'))` — this will reject any video payload as "corrupted." Must be changed to also accept `data:video/`. |
| 2 | **Decoder renders into `<img>` tag only** | [decoder.js:313](file:///d:/codec64/static/js/decoder.js#L313) | `renderDecoded()` always puts the result into an `<img>` element. Video payloads need a `<video>` element with playback controls. |
| 3 | **PNG reader only accepts `data:` or `{` prefixes** | [pngHandler.js:113](file:///d:/codec64/static/js/pngHandler.js#L113) | `if (result.startsWith('data:') \|\| result.startsWith('{'))` — video binary payloads encoded differently won't be recognized. |
| 4 | **File input accepts only images** | [app.html:864](file:///d:/codec64/app.html#L864) | `accept=".jpg,.jpeg,.png"` — the encoder file input needs to also accept video MIME types. |

### 🟡 Should Fix for Quality

| # | Issue | File | Details |
|---|-------|------|---------|
| 5 | **Crypto salt is not random** | [crypto.js:31](file:///d:/codec64/static/js/crypto.js#L31) | Uses `'codec64-secure-salt'` — same password = same key for all users. Should generate a random salt and prepend it to the ciphertext. |
| 6 | **MAX_PX resize applied to all files** | [encoder.js:104](file:///d:/codec64/static/js/encoder.js#L104) | The `MAX_PX = 1280` cap resizes all images. Video files should NOT be resized at all — they should be encoded as raw binary without any canvas processing. |
| 7 | **No `blob:` URL cleanup on page unload** | [decoder.js](file:///d:/codec64/static/js/decoder.js) / [ui.js](file:///d:/codec64/static/js/ui.js) | Created `URL.createObjectURL()` blobs are revoked in some paths but not all. Adding video (larger blobs) will make memory leaks more noticeable. |

---

## 3. New Feature Ideas & Suggestions

### 🚀 High-Value Features to Add

#### A. Shareable Decode Links (Huge for SaaS)
Instead of requiring the recipient to manually visit Codec64 and upload the carrier PNG, generate a **shareable link** like:
```
https://codec64.vercel.app/decode?id=abc123
```
The carrier PNG is fetched from the dashboard database and decoded client-side. The recipient still needs the password (if encrypted) — zero-knowledge is preserved.

> [!TIP]
> This is a **killer SaaS feature** — it turns Codec64 from a "tool I use alone" into a "tool I share with others," which is the growth driver of every SaaS product.

#### B. Expiring Links / Self-Destructing Files
Allow users to set an **expiration** on their dashboard files:
- After X views, the file is auto-deleted
- After X hours/days, the file is auto-deleted

This is perfect for sending sensitive content.

#### C. Video Thumbnail Preview on Carrier PNG
Instead of embedding the video inside a blank 8×8 black PNG, extract a **single frame** from the video (using `<canvas>` + `<video>`) and use it as the carrier image. This way the carrier PNG actually shows a blurred/pixelated preview of the video, making it visually meaningful while the actual video is hidden in the appended bytes.

#### D. Batch Encoding
Allow users to upload **multiple images or videos** at once and download a ZIP of carrier PNGs. Useful for photographers or content creators who want to protect a whole gallery.

#### E. File Integrity Verification (Checksum)
Add a **SHA-256 hash** of the original file inside the carrier payload. When decoding, verify the hash to confirm the file hasn't been tampered with. Show a green "✓ Verified" or red "⚠ Modified" badge.

#### F. Usage Analytics Dashboard (For You, the Admin)
Track anonymized metrics:
- Total encodes/decodes per day
- Average file sizes
- Most used features (image vs video, encrypted vs normal)
- User retention (how many return users)

You already have Google Analytics (`G-M991NFRCWE`), but a simple internal dashboard would give you more actionable data.

#### G. API Access (Premium Tier)
Offer a REST API for developers to encode/decode programmatically:
```
POST /api/encode   { file: <base64>, password?: <string> }
→ { carrier_png: <base64> }
```
This could be a **paid tier** feature for SaaS monetization.

#### H. Mobile PWA Support
Add a `manifest.json` and service worker to make Codec64 installable as a Progressive Web App. Users can add it to their home screen and use it offline (the core encode/decode is 100% client-side).

---

## 4. Revised Carrier PNG Format (Recommendation)

The current format needs a version and type header to support video. Here's the proposed v2 format:

```
[Valid PNG bytes (IHDR + IDAT + IEND)]
[B64CODEC::START\x00]          ← 16-byte marker (unchanged)
[1-byte version]                ← 0x02 for v2
[1-byte payload type]           ← 0x01 = image, 0x02 = video
[4-byte original MIME length]   ← e.g. length of "video/mp4"
[N-byte MIME string]            ← e.g. "video/mp4"
[1-byte encryption flag]        ← 0x00 = plain, 0x01 = encrypted
[4-byte payload length]         ← length of the base64/encrypted payload
[N-byte payload]                ← the actual data
```

This is **backward-compatible** — the existing v1 reader scans for `B64CODEC::START\x00` and then reads 4-byte length, which would now hit the version byte. We can detect v1 vs v2 by checking if the first byte after the marker is `0x01` or `0x02` (version) vs a large number (old 4-byte length).

---

## 5. Summary — Priority Order

| Priority | Item | Category |
|----------|------|----------|
| 🔴 P0 | Fix payload type marker (v2 format) | Spec gap |
| 🔴 P0 | Fix decoder to handle video payloads | Code blocker |
| 🔴 P0 | Fix random salt in crypto.js | Security |
| 🔴 P0 | Use Supabase Storage instead of TEXT column | Architecture |
| 🟡 P1 | Add progress bar for video encoding | UX |
| 🟡 P1 | Add video thumbnail as carrier image | UX |
| 🟡 P1 | Add email verification to auth | Security |
| 🟡 P1 | Add shareable decode links | Growth |
| 🟢 P2 | Add expiring/self-destructing files | Feature |
| 🟢 P2 | Add batch encoding | Feature |
| 🟢 P2 | Add file integrity checksum | Feature |
| 🟢 P2 | Add PWA support | Feature |
| 🔵 P3 | API access (premium) | Monetization |
| 🔵 P3 | Admin analytics dashboard | Operations |
