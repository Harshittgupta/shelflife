---
description: Phase 4 - inventory capture by packet scan and manual entry (§4.1)
---
Implement §4.1.

Backend: create a batch with product, gtin, expiry_date, date_type, quantity and a
photo reference. Reject past dates. Store captured_by and captured_at. Only active
shops may create batches.

PWA: mobile-first screen where the owner scans or types a barcode, photographs the
date, sees the extracted date in an editable field, and must press Confirm before
saving. Manual entry is the fallback, with a photo required.

Product lookup: our own products table first. If absent, the owner types the name
and it is saved. Do not auto-fill from any source not in docs/VERIFIED.md.

No sample batches in code.

Tests: expired date rejected; batch created end to end through the API; an
unconfirmed capture is never saved; an inactive shop cannot create a batch.

Gate: tests pass, and I have captured one real batch at a real shop.
