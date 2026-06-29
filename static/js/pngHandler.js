/**
 * pngHandler.js — v2 Carrier PNG Format
 *
 * v1 format (legacy, still fully supported for reading):
 *   [PNG bytes] + [marker 16B] + [4-byte payload length] + [payload string]
 *
 * v2 format (new):
 *   [PNG bytes] + [marker 16B] + [version 1B] + [type 1B] + [MIME len 4B]
 *   + [MIME string NB] + [encrypted flag 1B] + [payload len 4B] + [payload NB]
 *
 * Detection: After the marker, if the first byte is 0x02 → v2.
 * In v1 the first 4 bytes are a big-endian length; the first byte is
 * typically 0x00 for payloads < 16 MB, so 0x02 is unambiguous.
 *
 * readPNGPayload() returns:
 *   - v1: a plain string (data URL or encrypted JSON)
 *   - v2: an object { version, payloadType, mime, isEncrypted, data }
 *   - null if no payload found
 */

// ── PNG signature ─────────────────────────────────────────────────────────────
const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function isPNG(bytes) {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return false;
  return true;
}

// ── Magic marker — 16 bytes, unique, can't appear in base64 ──────────────────
const MARKER_STR = 'B64CODEC::START\x00';

function markerBytes() {
  const b = new Uint8Array(MARKER_STR.length);
  for (let i = 0; i < MARKER_STR.length; i++) b[i] = MARKER_STR.charCodeAt(i) & 0xff;
  return b;
}

// ── v2 constants ──────────────────────────────────────────────────────────────
const CARRIER_VERSION_2 = 0x02;
const PAYLOAD_TYPE_IMAGE = 0x01;
const PAYLOAD_TYPE_VIDEO = 0x02;

// ── v1 Writer (unchanged — used by existing image encoder) ────────────────────
/**
 * Appends [marker + 4-byte-length + payload] after the PNG IEND chunk.
 * The length prefix lets the reader verify it got everything.
 *
 * @param {Uint8Array} pngBytes
 * @param {string}     payload   ASCII base64 data URL
 * @returns {Uint8Array}
 */
function appendPayloadToPNG(pngBytes, payload) {
  const marker = markerBytes();

  // Encode payload as bytes
  const payLen = payload.length;
  const payBuf = new Uint8Array(payLen);
  for (let i = 0; i < payLen; i++) payBuf[i] = payload.charCodeAt(i) & 0xff;

  // 4-byte big-endian length prefix
  const lenBuf = new Uint8Array(4);
  lenBuf[0] = (payLen >>> 24) & 0xff;
  lenBuf[1] = (payLen >>> 16) & 0xff;
  lenBuf[2] = (payLen >>> 8) & 0xff;
  lenBuf[3] = payLen & 0xff;

  const out = new Uint8Array(pngBytes.length + marker.length + 4 + payLen);
  out.set(pngBytes, 0);
  out.set(marker, pngBytes.length);
  out.set(lenBuf, pngBytes.length + marker.length);
  out.set(payBuf, pngBytes.length + marker.length + 4);
  return out;
}

// ── v2 Writer ─────────────────────────────────────────────────────────────────
/**
 * Appends the v2 carrier header + payload after the PNG IEND chunk.
 *
 * Layout after marker:
 *   [version 1B] [type 1B] [MIME len 4B] [MIME NB] [encrypted 1B] [payload len 4B] [payload NB]
 *
 * @param {Uint8Array} pngBytes     — valid PNG file bytes
 * @param {string}     payload      — the data to embed (base64 string or encrypted JSON string)
 * @param {number}     payloadType  — PAYLOAD_TYPE_IMAGE (0x01) or PAYLOAD_TYPE_VIDEO (0x02)
 * @param {string}     mimeType     — original file MIME, e.g. 'video/mp4' or 'image/png'
 * @param {boolean}    isEncrypted  — whether the payload is encrypted
 * @returns {Uint8Array}
 */
function appendPayloadToPNGv2(pngBytes, payload, payloadType, mimeType, isEncrypted) {
  const marker = markerBytes();

  // Encode MIME string as bytes
  const mimeBytes = new Uint8Array(mimeType.length);
  for (let i = 0; i < mimeType.length; i++) mimeBytes[i] = mimeType.charCodeAt(i) & 0xff;

  // Encode payload as bytes
  const payLen = payload.length;
  const payBuf = new Uint8Array(payLen);
  for (let i = 0; i < payLen; i++) payBuf[i] = payload.charCodeAt(i) & 0xff;

  // Build header:
  //   version(1) + type(1) + mimeLen(4) + mime(N) + encrypted(1) + payloadLen(4)
  const headerSize = 1 + 1 + 4 + mimeType.length + 1 + 4;
  const header = new Uint8Array(headerSize);
  let pos = 0;

  // Version
  header[pos++] = CARRIER_VERSION_2;

  // Payload type
  header[pos++] = payloadType;

  // MIME length (4 bytes big-endian)
  const mLen = mimeType.length;
  header[pos++] = (mLen >>> 24) & 0xff;
  header[pos++] = (mLen >>> 16) & 0xff;
  header[pos++] = (mLen >>> 8) & 0xff;
  header[pos++] = mLen & 0xff;

  // MIME string
  header.set(mimeBytes, pos);
  pos += mLen;

  // Encryption flag
  header[pos++] = isEncrypted ? 0x01 : 0x00;

  // Payload length (4 bytes big-endian)
  header[pos++] = (payLen >>> 24) & 0xff;
  header[pos++] = (payLen >>> 16) & 0xff;
  header[pos++] = (payLen >>> 8) & 0xff;
  header[pos++] = payLen & 0xff;

  // Assemble: PNG + marker + header + payload
  const totalSize = pngBytes.length + marker.length + headerSize + payLen;
  const out = new Uint8Array(totalSize);
  let offset = 0;

  out.set(pngBytes, offset);         offset += pngBytes.length;
  out.set(marker, offset);           offset += marker.length;
  out.set(header, offset);           offset += headerSize;
  out.set(payBuf, offset);

  return out;
}

// ── Reader ────────────────────────────────────────────────────────────────────
/**
 * Searches the ENTIRE file for the marker (after PNG signature).
 * Detects v1 vs v2 format and returns accordingly:
 *
 *   v1 → string (data URL or encrypted JSON)
 *   v2 → { version: 2, payloadType: 'image'|'video', mime: string,
 *           isEncrypted: boolean, data: string }
 *   not found → null
 *
 * Falls back to legacy tEXt chunk for files made with the old method.
 *
 * @param  {Uint8Array} bytes
 * @returns {string|object|null}
 */
function readPNGPayload(bytes) {
  if (!isPNG(bytes)) return null;

  const marker = markerBytes();
  const mLen = marker.length;

  // ── Strategy 1: scan whole file for marker ─────────────────────────────
  const searchEnd = bytes.length - mLen;
  for (let i = 8; i <= searchEnd; i++) {
    // Quick first-byte check before full comparison
    if (bytes[i] !== marker[0]) continue;

    let match = true;
    for (let j = 1; j < mLen; j++) {
      if (bytes[i + j] !== marker[j]) { match = false; break; }
    }
    if (!match) continue;

    // Marker found at position i
    const afterMarker = i + mLen;

    // ── Detect v2 vs v1 ─────────────────────────────────────────────────
    // v2: first byte after marker is CARRIER_VERSION_2 (0x02)
    // v1: first byte is part of a 4-byte length, typically 0x00 for <16MB payloads
    if (afterMarker < bytes.length && bytes[afterMarker] === CARRIER_VERSION_2) {
      return readV2Payload(bytes, afterMarker);
    }

    // ── v1: read 4-byte length prefix ───────────────────────────────────
    if (afterMarker + 4 <= bytes.length) {
      const payLen = ((bytes[afterMarker] << 24) |
        (bytes[afterMarker + 1] << 16) |
        (bytes[afterMarker + 2] << 8) |
        bytes[afterMarker + 3]) >>> 0;

      const payStart = afterMarker + 4;
      const payEnd = payStart + payLen;

      if (payLen > 0 && payEnd <= bytes.length) {
        const chars = new Array(payLen);
        for (let k = 0; k < payLen; k++) chars[k] = String.fromCharCode(bytes[payStart + k]);
        const result = chars.join('');
        // Accept both plain data URLs and encrypted JSON payloads
        if (result.startsWith('data:') || result.startsWith('{')) return result;
      }
    }

    // Fallback: no length prefix (old builds) — read until end of file
    const tail = bytes.slice(afterMarker);
    const chars = new Array(tail.length);
    for (let k = 0; k < tail.length; k++) chars[k] = String.fromCharCode(tail[k]);
    const result = chars.join('');
    if (result.startsWith('data:') || result.startsWith('{')) return result;
  }

  // ── Strategy 2: tEXt chunk (legacy fallback) ────────────────────────────
  return readPNGTextChunk(bytes, 'b64codec');
}

// ── v2 payload parser ─────────────────────────────────────────────────────────
/**
 * Parses a v2 header starting at `offset` (the version byte position).
 *
 * @param {Uint8Array} bytes   — full file bytes
 * @param {number}     offset  — position of the version byte
 * @returns {object|null}
 */
function readV2Payload(bytes, offset) {
  let pos = offset;

  // Version (already verified as 0x02)
  const version = bytes[pos++];

  // Payload type
  if (pos >= bytes.length) return null;
  const typeByte = bytes[pos++];
  const payloadType = typeByte === PAYLOAD_TYPE_VIDEO ? 'video' : 'image';

  // MIME length (4 bytes big-endian)
  if (pos + 4 > bytes.length) return null;
  const mimeLen = readU32(bytes, pos);
  pos += 4;

  // MIME string
  if (pos + mimeLen > bytes.length) return null;
  const mime = readStr(bytes, pos, mimeLen);
  pos += mimeLen;

  // Encryption flag
  if (pos >= bytes.length) return null;
  const isEncrypted = bytes[pos++] === 0x01;

  // Payload length (4 bytes big-endian)
  if (pos + 4 > bytes.length) return null;
  const payLen = readU32(bytes, pos);
  pos += 4;

  // Payload data
  if (pos + payLen > bytes.length) return null;
  const chars = new Array(payLen);
  for (let k = 0; k < payLen; k++) chars[k] = String.fromCharCode(bytes[pos + k]);
  const data = chars.join('');

  return {
    version: version,
    payloadType: payloadType,
    mime: mime,
    isEncrypted: isEncrypted,
    data: data
  };
}

// ── IEND finder (kept for compat) ─────────────────────────────────────────────
function findIEND(bytes) {
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const len = readU32(bytes, offset);
    const type = readStr(bytes, offset + 4, 4);
    if (type === 'IEND') return offset;
    if (len > bytes.length) break;
    offset += 12 + len;
  }
  return -1;
}

// ── Legacy tEXt reader ────────────────────────────────────────────────────────
function readPNGTextChunk(bytes, keyword) {
  if (!isPNG(bytes)) return null;
  let offset = 8;

  while (offset + 12 <= bytes.length) {
    const len = readU32(bytes, offset);
    const type = readStr(bytes, offset + 4, 4);
    const ds = offset + 8;
    const de = ds + len;

    if (de > bytes.length) break;

    if (type === 'tEXt') {
      let nullPos = -1;
      for (let i = ds; i < de; i++) {
        if (bytes[i] === 0) { nullPos = i; break; }
      }
      if (nullPos !== -1) {
        const kw = readStr(bytes, ds, nullPos - ds);
        if (kw === keyword) {
          const chars = new Array(de - nullPos - 1);
          for (let k = 0; k < chars.length; k++) chars[k] = String.fromCharCode(bytes[nullPos + 1 + k]);
          return chars.join('');
        }
      }
    }

    if (type === 'IEND') break;
    offset = de + 4;
  }
  return null;
}

// ── Chunk builder ─────────────────────────────────────────────────────────────
function buildPNGChunk(type, data) {
  const len = data.length;
  const c = new Uint8Array(12 + len);
  c[0] = (len >>> 24) & 0xff; c[1] = (len >>> 16) & 0xff;
  c[2] = (len >>> 8) & 0xff; c[3] = len & 0xff;
  for (let i = 0; i < 4; i++) c[4 + i] = type.charCodeAt(i);
  c.set(data, 8);
  const crc = crc32(c.slice(4, 8 + len));
  c[8 + len] = (crc >>> 24) & 0xff; c[9 + len] = (crc >>> 16) & 0xff;
  c[10 + len] = (crc >>> 8) & 0xff; c[11 + len] = crc & 0xff;
  return c;
}

// ── CRC-32 ────────────────────────────────────────────────────────────────────
function crc32(buf) {
  if (!crc32._table) {
    crc32._table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      crc32._table[i] = c;
    }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = crc32._table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// ── Byte helpers ──────────────────────────────────────────────────────────────
function readU32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function readStr(b, o, n) {
  let s = '';
  for (let i = 0; i < n && o + i < b.length; i++) s += String.fromCharCode(b[o + i]);
  return s;
}

