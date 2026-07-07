/**
 * videoEncoder.js — Client-side video-to-carrier-PNG encoder
 *
 * Pipeline:
 *   1. Read video file as ArrayBuffer
 *   2. Extract a thumbnail frame using <video> + <canvas>
 *   3. Convert video bytes to Base64 data URL
 *   4. Optionally encrypt via encryptData()
 *   5. Build a v2 carrier PNG with the thumbnail as the visible image
 *   6. Expose the result as a downloadable Blob
 *
 * Dependencies: pngHandler.js (appendPayloadToPNGv2, buildPNGChunk, etc.)
 *               crypto.js (encryptData — optional)
 */

// ── Constants ─────────────────────────────────────────────────────────────────
const VIDEO_MAX_SIZE = 15 * 1024 * 1024; // 15 MB
const VIDEO_ACCEPT_TYPES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska'];
const THUMBNAIL_MAX_PX = 480; // thumbnail resolution cap

// ── State ─────────────────────────────────────────────────────────────────────
const videoState = {
  file: null,           // original File object
  thumbnailBlob: null,  // PNG blob of the extracted frame
  carrierBlob: null,    // final carrier PNG blob
  password: null,       // encryption password (null = no encryption)
};

// ── Utility: ArrayBuffer → Base64 string ──────────────────────────────────────
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

// ── Utility: detect MIME from file ────────────────────────────────────────────
function getVideoMime(file) {
  if (file.type && file.type.startsWith('video/')) return file.type;
  const ext = file.name.split('.').pop().toLowerCase();
  const map = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska' };
  return map[ext] || 'video/mp4';
}

// ── Step 1: Validate video file ───────────────────────────────────────────────
function validateVideoFile(file) {
  if (!file) return 'No file selected.';
  if (file.size > VIDEO_MAX_SIZE) {
    return 'File too large (' + formatBytes(file.size) + '). Maximum is ' + formatBytes(VIDEO_MAX_SIZE) + '.';
  }
  const mime = getVideoMime(file);
  if (!mime.startsWith('video/')) {
    return 'Not a video file. Please upload MP4, WebM, or MOV.';
  }
  return null; // valid
}

// ── Step 2: Extract thumbnail frame from video ────────────────────────────────
/**
 * Loads the video in an offscreen <video>, seeks to 1s (or 0s if short),
 * draws the frame onto a <canvas>, and returns a PNG Uint8Array.
 *
 * @param {File} file
 * @returns {Promise<Uint8Array>} PNG bytes of the thumbnail
 */
function extractVideoThumbnail(file) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    const blobURL = URL.createObjectURL(file);
    let resolved = false;

    function cleanup() {
      URL.revokeObjectURL(blobURL);
      video.removeAttribute('src');
      video.load(); // release resources
    }

    video.onerror = () => {
      cleanup();
      if (!resolved) {
        resolved = true;
        // Fallback: return a minimal blank PNG if thumbnail extraction fails
        resolve(makeMinimalPNG());
      }
    };

    video.onloadedmetadata = () => {
      // Seek to 1 second, or 25% into the video if it's very short
      const seekTime = Math.min(1, video.duration * 0.25);
      video.currentTime = seekTime;
    };

    video.onseeked = () => {
      if (resolved) return;
      resolved = true;

      try {
        // Scale down to thumbnail size
        let w = video.videoWidth;
        let h = video.videoHeight;
        if (w > THUMBNAIL_MAX_PX || h > THUMBNAIL_MAX_PX) {
          if (w >= h) { h = Math.round(h * THUMBNAIL_MAX_PX / w); w = THUMBNAIL_MAX_PX; }
          else { w = Math.round(w * THUMBNAIL_MAX_PX / h); h = THUMBNAIL_MAX_PX; }
        }
        // Ensure minimum size
        w = Math.max(w, 8);
        h = Math.max(h, 8);

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, w, h);

        // Add a subtle "▶" play icon overlay to indicate this is a video carrier
        const iconSize = Math.round(Math.min(w, h) * 0.2);
        const cx = w / 2;
        const cy = h / 2;

        // Semi-transparent dark circle
        ctx.beginPath();
        ctx.arc(cx, cy, iconSize, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
        ctx.fill();

        // White play triangle
        ctx.beginPath();
        const triSize = iconSize * 0.6;
        ctx.moveTo(cx - triSize * 0.4, cy - triSize);
        ctx.lineTo(cx - triSize * 0.4, cy + triSize);
        ctx.lineTo(cx + triSize * 0.8, cy);
        ctx.closePath();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fill();

        // Convert canvas to PNG blob then to Uint8Array
        canvas.toBlob(blob => {
          if (!blob) {
            cleanup();
            resolve(makeMinimalPNG());
            return;
          }
          const reader = new FileReader();
          reader.onload = () => {
            cleanup();
            resolve(new Uint8Array(reader.result));
          };
          reader.onerror = () => {
            cleanup();
            resolve(makeMinimalPNG());
          };
          reader.readAsArrayBuffer(blob);
        }, 'image/png');
      } catch (e) {
        cleanup();
        resolve(makeMinimalPNG());
      }
    };

    // Timeout: if the video doesn't load in 10s, fall back to blank PNG
    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve(makeMinimalPNG());
      }
    }, 10000);

    video.src = blobURL;
  });
}

// ── Step 3: Read video file as ArrayBuffer ────────────────────────────────────
function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Failed to read file: ' + file.name));
    reader.readAsArrayBuffer(file);
  });
}

// ── Step 4: Full encoding pipeline ────────────────────────────────────────────
/**
 * Encodes a video file into a v2 carrier PNG.
 *
 * @param {File}     file       — video file
 * @param {string|null} password — encryption password, or null for no encryption
 * @param {function} onProgress — callback(step, message) for UI progress updates
 *                                 step: 'reading' | 'thumbnail' | 'encoding' | 'encrypting' | 'building' | 'done'
 * @returns {Promise<Blob>} the carrier PNG as a Blob
 */
async function encodeVideo(file, password, onProgress) {
  const session = await window.Auth.requireAuth();
  if (!session) {
    if (typeof showToast === 'function') {
      showToast('You must log in or sign up to encode videos.', true);
    }
    setTimeout(() => {
      window.location.href = "login.html?message=Please%20log%20in%20to%20encode%20videos.";
    }, 1500);
    throw new Error('Authentication required.');
  }

  const progress = onProgress || (() => {});

  // Validate
  const err = validateVideoFile(file);
  if (err) throw new Error(err);

  const mime = getVideoMime(file);

  // 1. Extract thumbnail
  progress('thumbnail', 'Extracting video thumbnail…');
  const thumbnailPngBytes = await extractVideoThumbnail(file);

  // 2. Read video bytes
  progress('reading', 'Reading video file…');
  const videoBuffer = await readFileAsArrayBuffer(file);

  // 3. Convert to Base64 data URL
  progress('encoding', 'Converting to Base64…');
  const b64 = arrayBufferToBase64(videoBuffer);
  const dataUrl = 'data:' + mime + ';base64,' + b64;

  // 4. Encrypt if password is set
  let payload = dataUrl;
  let isEncrypted = false;

  if (password) {
    progress('encrypting', 'Encrypting video payload…');
    if (typeof encryptData !== 'function') {
      throw new Error('Encryption is not available. HTTPS is required for password protection.');
    }
    const encryptedPayload = await encryptData(dataUrl, password);
    payload = JSON.stringify({ type: 'encrypted', payload: encryptedPayload });
    isEncrypted = true;
  }

  // 5. Build v2 carrier PNG
  progress('building', 'Building carrier PNG…');
  const carrierBytes = appendPayloadToPNGv2(
    thumbnailPngBytes,
    payload,
    PAYLOAD_TYPE_VIDEO,
    mime,
    isEncrypted
  );

  const carrierBlob = new Blob([carrierBytes], { type: 'image/png' });

  // 6. Save to state
  videoState.file = file;
  videoState.carrierBlob = carrierBlob;
  videoState.password = password;

  progress('done', 'Video encoded successfully!');

  // Track event
  if (typeof trackEvent === 'function') {
    trackEvent('video_encoded', 'Processing', 'Video Encode', {
      file_size_kb: Math.round(file.size / 1024),
      encrypted: isEncrypted
    });
  }

  return carrierBlob;
}

// ── Download helper ───────────────────────────────────────────────────────────
function downloadVideoCarrier(filename) {
  if (!videoState.carrierBlob) return;

  const name = filename || 'codec64-video-carrier.png';
  const url = URL.createObjectURL(videoState.carrierBlob);

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  if (isIOS) {
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    announce('Opened carrier PNG in new tab. Long-press to save.');
    return;
  }

  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  announce('Download started: ' + name);
}

// ── Cleanup ───────────────────────────────────────────────────────────────────
function clearVideoEncoder() {
  videoState.file = null;
  videoState.thumbnailBlob = null;
  videoState.carrierBlob = null;
  videoState.password = null;
}
