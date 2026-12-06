import { describe, expect, it } from 'vitest';
import {
  createEmptyCaptureDraft,
  extractExpiryDateCandidate,
  submitBatchCapture,
  validateCaptureDraft,
} from './capture-logic.js';

describe('PWA inventory capture logic (§4.1, §4.10)', () => {
  it('extracts common Indian printed packet date formats from OCR text without inventing dates', () => {
    expect(extractExpiryDateCandidate('BEST BEFORE 15/12/2026')).toBe('2026-12-15');
    expect(extractExpiryDateCandidate('USE BY 08-01-27')).toBe('2027-01-08');
    expect(extractExpiryDateCandidate('EXP 22 DEC 2026')).toBe('2026-12-22');
    expect(extractExpiryDateCandidate('EXPIRY 2026-12-19')).toBe('2026-12-19');
    expect(extractExpiryDateCandidate('PKD 10/2026 EXP 12/2026')).toBe('2026-10-01');
    expect(extractExpiryDateCandidate('blurry unreadable text')).toBeNull();
  });

  it('never submits without confirmation, MRP price, photo, or shop session token', async () => {
    let fetchCalls = 0;
    let capturedAuth = '';
    const mockFetch: typeof fetch = (_input, init) => {
      fetchCalls += 1;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      capturedAuth = headers['Authorization'] ?? '';
      return Promise.resolve(
        new Response(JSON.stringify({ batch: { id: 'b-1' } }), { status: 201 }),
      );
    };

    const unconfirmed = {
      ...createEmptyCaptureDraft('shop-1', 'Owner'),
      productName: 'Bread',
      category: 'bakery',
      expiryDate: '2026-12-10',
      qty: 3,
      listPricePaise: 4500,
      photoBase64: 'ZmFrZQ==',
      confirmed: false,
    };

    expect(validateCaptureDraft(unconfirmed)).toMatch(/Confirm/i);
    await expect(submitBatchCapture(unconfirmed, '', 'tok-1', mockFetch)).rejects.toThrow(
      /Confirm/i,
    );
    expect(fetchCalls).toBe(0);

    const noPrice = { ...unconfirmed, confirmed: true, listPricePaise: 0 };
    await expect(submitBatchCapture(noPrice, '', 'tok-1', mockFetch)).rejects.toThrow(/MRP/i);
    expect(fetchCalls).toBe(0);

    const noPhoto = { ...unconfirmed, confirmed: true, photoBase64: '' };
    await expect(submitBatchCapture(noPhoto, '', 'tok-1', mockFetch)).rejects.toThrow(
      /photo is required/i,
    );
    expect(fetchCalls).toBe(0);

    const confirmed = { ...unconfirmed, confirmed: true };
    await expect(submitBatchCapture(confirmed, '', '', mockFetch)).rejects.toThrow(/PIN/i);
    expect(fetchCalls).toBe(0);

    const saved = await submitBatchCapture(confirmed, 'http://localhost:3000', 'tok-1', mockFetch);
    expect(saved.id).toBe('b-1');
    expect(capturedAuth).toBe('Bearer tok-1');
    expect(fetchCalls).toBe(1);
  });
});
