import { extractExpiryDateCandidate } from './capture-logic.js';

export const TARGET_PHOTO_MAX_BYTES = 200_000;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => {
      reject(new Error('Failed to encode resized image'));
    };
    reader.readAsDataURL(blob);
  });
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Canvas JPEG compression failed'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      quality,
    );
  });
}

/**
 * Resize and JPEG-compress a packet photo in the browser to `<= 200 KB` for Postgres storage (§16).
 */
export async function resizePacketPhoto(
  file: Blob,
  maxBytes = TARGET_PHOTO_MAX_BYTES,
): Promise<{ blob: Blob; base64: string; bytes: number }> {
  const bitmap = await createImageBitmap(file);
  try {
    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    let width = Math.max(1, Math.round(bitmap.width * scale));
    let height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable');
    }

    for (let pass = 0; pass < 4; pass += 1) {
      canvas.width = width;
      canvas.height = height;
      ctx.drawImage(bitmap, 0, 0, width, height);

      for (const quality of [0.8, 0.65, 0.5, 0.35]) {
        const blob = await canvasToJpegBlob(canvas, quality);
        if (blob.size <= maxBytes) {
          return { blob, base64: await blobToBase64(blob), bytes: blob.size };
        }
      }
      width = Math.max(160, Math.round(width * 0.75));
      height = Math.max(160, Math.round(height * 0.75));
    }

    const fallbackBlob = await canvasToJpegBlob(canvas, 0.3);
    return {
      blob: fallbackBlob,
      base64: await blobToBase64(fallbackBlob),
      bytes: fallbackBlob.size,
    };
  } finally {
    bitmap.close();
  }
}

/** Run client-side Tesseract OCR on a packet photo and propose an expiry date candidate. */
export async function ocrPacketDate(
  imageBlob: Blob,
): Promise<{ rawText: string; candidateDate: string | null }> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng');
  try {
    const result = await worker.recognize(imageBlob);
    const rawText = result.data.text;
    return {
      rawText,
      candidateDate: extractExpiryDateCandidate(rawText),
    };
  } finally {
    await worker.terminate();
  }
}
