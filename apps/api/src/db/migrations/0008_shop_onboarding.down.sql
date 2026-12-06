DROP INDEX IF EXISTS shop_sessions_shop_idx;
DROP TABLE IF EXISTS shop_sessions;
DROP INDEX IF EXISTS shops_single_team_demo_idx;
ALTER TABLE shops
  DROP COLUMN IF EXISTS pin_hash,
  DROP COLUMN IF EXISTS shop_type,
  DROP COLUMN IF EXISTS name;
