UPDATE shops
   SET status = CASE WHEN approved_at IS NOT NULL THEN 'active' ELSE 'pending' END
 WHERE status = 'test_entry';

UPDATE buyers
   SET status = CASE WHEN approved_at IS NOT NULL THEN 'active' ELSE 'pending' END
 WHERE status = 'test_entry';

ALTER TABLE shops DROP CONSTRAINT IF EXISTS shops_status_check;
ALTER TABLE shops
  ADD CONSTRAINT shops_status_check
  CHECK (status IN ('pending', 'active', 'suspended'));

ALTER TABLE buyers DROP CONSTRAINT IF EXISTS buyers_status_check;
ALTER TABLE buyers
  ADD CONSTRAINT buyers_status_check
  CHECK (status IN ('pending', 'active', 'suspended'));
