import { lucideIcon } from './icons.js';
import { esc, showToast } from './utils.js';
import { t } from './i18n.js';

// ===================================================================
// AVATAR CROP — pick an image, crop it square, get a JPEG data URL
// ===================================================================
//
// The crop mechanics are the birthday avatar pipeline's (drag, wheel
// and pinch over a ring-masked square, canvas render, JPEG quality
// 0.7), lifted into a caller-agnostic helper: the caller supplies the
// modal title, the output edge (384×384 by default; group avatars pass
// 192 — see GROUP_AVATAR_SIZE in sharing-interface.js — and birthday
// avatars pass BIRTHDAY_AVATAR_SIZE below) and an async
// onSave(dataUrl) that persists the result wherever it belongs.
// Callers: both birthday flows (the add flow stages the data URL for
// the insert, the edit flow writes the row) and the group avatar.
//
// Resolves true when a photo was saved, false when the user backed
// out at any step (file dialog, crop cancel). A failed save toasts the
// error and keeps the crop open for a retry, like the birthday flow.
// ===================================================================

export const AVATAR_MAX_SIZE = 384; // px — 4× display resolution
export const AVATAR_QUALITY = 0.7; // JPEG quality

// Birthday avatars: 192×192 output, and a stored photo is due the
// load-time downscale when it exceeds either limit (see
// birthdayAvatarNeedsDownscale). The largest birthday rendering is
// the 128px preview overlay — every other surface is 68px or less —
// so 192 covers the biggest at 1.5× and the rest at ~3× or more,
// the same output edge as group avatars. The 40,000-char backstop
// matches the group cap: a 384×384 q0.7 photo runs ~15–55K chars,
// so length alone never convicts a current-size photo (its noise
// ceiling at 192×192 measures ~27K chars).
export const BIRTHDAY_AVATAR_SIZE = 192; // px — the crop output edge for birthday avatars
export const BIRTHDAY_AVATAR_MAX_LENGTH = 40000; // chars — stored-length backstop for the migration

export function pickAvatarImage({ title, onSave, size = AVATAR_MAX_SIZE }) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', () => {
      const file = input.files[0];
      if (!file) { resolve(false); return; }
      showAvatarCropModal(file, title, onSave, resolve, size);
    });
    input.click();
  });
}

/**
 * Re-encode an existing image data URL at the given square edge, JPEG
 * at the pipeline quality — the avatar migrations' shrink step
 * (a stored 384×384 photo re-saved at 192×192, for group avatars and
 * birthday avatars alike). Resolves the new data URL, or null when
 * the image cannot be decoded or encoded here; the caller keeps the
 * original in that case.
 */
/**
 * The pixel dimensions a JPEG data URL declares, read from its SOF
 * marker — no decode, so it runs anywhere. Generic over any JPEG
 * data URL; sharing-interface.js keeps its own group-prefixed copy
 * (groupAvatarDimensions) because that module is import-free by
 * design and cannot depend on this DOM-side pipeline. Returns null
 * when the value is not a parseable JPEG stream.
 */
export function jpegDataUrlDimensions(value) {
  if (typeof value !== 'string' || !value.startsWith('data:image/jpeg;base64,')) return null;
  let bytes;
  try {
    const bin = atob(value.slice('data:image/jpeg;base64,'.length));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch { return null; }
  if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
  let off = 2;
  while (off + 4 <= bytes.length) {
    if (bytes[off] !== 0xFF) return null;
    const marker = bytes[off + 1];
    if (marker === 0xDA) return null; // SOS: image data starts, no SOF seen
    const segLen = (bytes[off + 2] << 8) | bytes[off + 3];
    if (segLen < 2) return null;
    // SOF0–SOF15 carry the frame size, except DHT (C4), JPG (C8), DAC (CC).
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      if (off + 9 > bytes.length) return null;
      const height = (bytes[off + 5] << 8) | bytes[off + 6];
      const width = (bytes[off + 7] << 8) | bytes[off + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    off += 2 + segLen;
  }
  return null;
}

/**
 * True when a stored birthday avatar predates the current limits —
 * declaring a frame larger than the 192px output (the primary
 * trigger: every pre-limit photo is a 384px frame), or longer than
 * the 40,000-char backstop — and is therefore due the load-time
 * downscale in birthdays.js.
 */
export function birthdayAvatarNeedsDownscale(value) {
  if (typeof value !== 'string' || !value) return false;
  if (value.length > BIRTHDAY_AVATAR_MAX_LENGTH) return true;
  const dims = jpegDataUrlDimensions(value);
  return !!dims && (dims.width > BIRTHDAY_AVATAR_SIZE || dims.height > BIRTHDAY_AVATAR_SIZE);
}

export function downscaleAvatarDataUrl(dataUrl, size) {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) { resolve(null); return; }
          ctx.drawImage(img, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', AVATAR_QUALITY));
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    } catch { resolve(null); }
  });
}

function showAvatarCropModal(file, title, onSave, resolve, size = AVATAR_MAX_SIZE) {
  let overlay = document.getElementById('imageCropOverlay');
  if (overlay) overlay.remove();
  overlay = document.createElement('div');
  overlay.id = 'imageCropOverlay';
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<div class="modal avatar-crop-modal">
    <h2>${esc(title)}</h2>
    <div class="avatar-crop-container">
      <img class="avatar-crop-img" id="imageCropImg" alt="Avatar preview">
      <div class="avatar-crop-ring"></div>
    </div>
    <div class="modal-actions">
      <button class="modal-cancel" id="imageCropCancel">${t('common.cancel')}</button>
      <button class="modal-save" id="imageCropSave">${lucideIcon('check', 14)} ${t('common.save')}</button>
    </div>
  </div>`;
  document.getElementById('app').appendChild(overlay);
  overlay.style.display = 'flex';

  const img = document.getElementById('imageCropImg');
  const container = overlay.querySelector('.avatar-crop-container');
  let scale = 1, tx = 0, ty = 0, dragging = false, lastX, lastY;
  let pinchDist0 = null, scale0 = 1;

  img.onload = () => {
    const cw = container.clientWidth, ch = container.clientHeight;
    const aspect = img.naturalWidth / img.naturalHeight;
    let iw, ih;
    if (aspect > 1) { ih = ch; iw = ch * aspect; } else { iw = cw; ih = cw / aspect; }
    scale = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
    tx = (cw - img.naturalWidth * scale) / 2;
    ty = (ch - img.naturalHeight * scale) / 2;
    applyTransform();
  };
  img.src = URL.createObjectURL(file);

  function applyTransform() { img.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`; }

  function clampPosition() {
    const cw = container.clientWidth, ch = container.clientHeight;
    const sw = img.naturalWidth * scale, sh = img.naturalHeight * scale;
    tx = Math.min(0, Math.max(cw - sw, tx));
    ty = Math.min(0, Math.max(ch - sh, ty));
  }

  function clampScale() {
    const cw = container.clientWidth, ch = container.clientHeight;
    const minScale = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
    if (scale < minScale) scale = minScale;
    if (scale > minScale * 5) scale = minScale * 5;
  }

  // Mouse drag
  container.addEventListener('mousedown', e => { dragging = true; lastX = e.clientX; lastY = e.clientY; e.preventDefault(); });
  window.addEventListener('mousemove', e => { if (!dragging) return; tx += e.clientX - lastX; ty += e.clientY - lastY; lastX = e.clientX; lastY = e.clientY; clampPosition(); applyTransform(); });
  window.addEventListener('mouseup', () => { dragging = false; });
  container.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = container.getBoundingClientRect();
    const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
    const oldScale = scale;
    scale *= e.deltaY < 0 ? 1.1 : 0.9;
    clampScale();
    tx = cx - (cx - tx) * (scale / oldScale);
    ty = cy - (cy - ty) * (scale / oldScale);
    clampPosition(); applyTransform();
  }, { passive: false });

  // Touch drag + pinch
  container.addEventListener('touchstart', e => {
    if (e.touches.length === 1) { dragging = true; lastX = e.touches[0].clientX; lastY = e.touches[0].clientY; }
    if (e.touches.length === 2) { dragging = false; pinchDist0 = Math.hypot(e.touches[1].clientX - e.touches[0].clientX, e.touches[1].clientY - e.touches[0].clientY); scale0 = scale; }
    e.preventDefault();
  }, { passive: false });
  container.addEventListener('touchmove', e => {
    if (e.touches.length === 1 && dragging) {
      tx += e.touches[0].clientX - lastX; ty += e.touches[0].clientY - lastY;
      lastX = e.touches[0].clientX; lastY = e.touches[0].clientY;
      clampPosition(); applyTransform();
    }
    if (e.touches.length === 2 && pinchDist0) {
      const dist = Math.hypot(e.touches[1].clientX - e.touches[0].clientX, e.touches[1].clientY - e.touches[0].clientY);
      const rect = container.getBoundingClientRect();
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      const oldScale = scale;
      scale = scale0 * (dist / pinchDist0);
      clampScale();
      tx = cx - (cx - tx) * (scale / oldScale);
      ty = cy - (cy - ty) * (scale / oldScale);
      clampPosition(); applyTransform();
    }
    e.preventDefault();
  }, { passive: false });
  container.addEventListener('touchend', e => { if (e.touches.length < 2) pinchDist0 = null; if (e.touches.length === 0) dragging = false; });

  const close = (saved) => { overlay.remove(); resolve(saved); };
  document.getElementById('imageCropCancel').addEventListener('click', () => close(false));
  document.getElementById('imageCropSave').addEventListener('click', async function () {
    const btn = this;
    if (btn.disabled) return;
    btn.disabled = true;
    btn.classList.add('is-pending');
    try {
      const cw = container.clientWidth;
      const canvas = document.createElement('canvas');
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d');
      // Map the visible square back to source image coordinates
      const sx = -tx / scale;
      const sy = -ty / scale;
      const sSize = cw / scale;
      ctx.drawImage(img, sx, sy, sSize, sSize, 0, 0, size, size);
      const dataUrl = canvas.toDataURL('image/jpeg', AVATAR_QUALITY);
      await onSave(dataUrl);
      close(true);
    } catch (e) {
      showToast(e?.message || t('toast.failed_to_save'), 'error');
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-pending');
    }
  });

  overlay.addEventListener('click', e => { if (e.target === overlay) close(false); });
}
