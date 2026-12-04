// Browser media helpers for evidence (FR-D02 photos ≤ 2 MB each, FR-D03 audio ≤ 5 min / 10 MB).
import { LIMITS_EVIDENCE } from '@domain/mod.ts';

/** Scale (w, h) down to fit inside a max × max box, keeping the aspect ratio. Never scales up. */
export function fitWithin(w: number, h: number, max: number): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

/** Re-encode a photo as JPEG, shrinking dimensions/quality until it is ≤ maxBytes. */
export async function compressImage(file: File, maxBytes = LIMITS_EVIDENCE.maxPhotoBytes): Promise<Blob> {
  if (file.size <= maxBytes && file.type === 'image/jpeg') return file;
  const bmp = await createImageBitmap(file);
  let max = 2400;
  for (let attempt = 0; attempt < 6; attempt++) {
    const { w, h } = fitWithin(bmp.width, bmp.height, max);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    for (const q of [0.85, 0.72, 0.6]) {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q));
      if (blob && blob.size <= maxBytes) return blob;
    }
    max = Math.round(max * 0.75);
  }
  throw new Error('photo_too_large');
}

/** Duration in seconds of an audio file/blob, read from its metadata (webm from MediaRecorder may need a seek). */
export function audioDuration(blob: Blob): Promise<number> {
  return new Promise((resolve, reject) => {
    const a = document.createElement('audio');
    const url = URL.createObjectURL(blob);
    const done = (v: number) => { URL.revokeObjectURL(url); resolve(v); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      if (Number.isFinite(a.duration)) return done(a.duration);
      a.currentTime = 1e7; // Chrome reports Infinity for fresh webm until seeked
      a.ontimeupdate = () => { a.ontimeupdate = null; done(a.duration); };
    };
    a.onerror = () => { URL.revokeObjectURL(url); reject(new Error('audio_unreadable')); };
    a.src = url;
  });
}

/** Best recording container this browser supports (Chrome Android → webm/opus, Safari iOS → mp4/aac). */
export function pickAudioMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/mpeg'].find((m) => MediaRecorder.isTypeSupported?.(m));
}

export const AUDIO_ACCEPT = 'audio/mp4,audio/m4a,audio/x-m4a,audio/mpeg,audio/webm,.m4a,.mp3,.webm';
