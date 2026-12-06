ALTER TABLE shops DROP CONSTRAINT IF EXISTS shops_status_check;
ALTER TABLE shops
  ADD CONSTRAINT shops_status_check
  CHECK (status IN ('pending', 'active', 'suspended', 'test_entry'));

ALTER TABLE buyers DROP CONSTRAINT IF EXISTS buyers_status_check;
ALTER TABLE buyers
  ADD CONSTRAINT buyers_status_check
  CHECK (status IN ('pending', 'active', 'suspended', 'test_entry'));

UPDATE shops
   SET status = 'test_entry'
 WHERE id IN (
   '4434ce08-c8a9-46e7-b872-37e6fe956f77',
   'b5699da2-e337-48cf-b883-e14f39b2b71d',
   'afc4c430-083e-489f-b397-66d771378eb1',
   '6e3c730f-1e64-431e-a9ab-350b415fb266'
 );

UPDATE buyers
   SET status = 'test_entry'
 WHERE id IN (
   '39d21c9c-3245-4cbd-8bce-050952a76826',
   '89b46aa8-fdc9-45a8-a2ee-36d672761a99',
   '8c222790-3ba2-4f91-95ff-ce76bf3586c2'
 );
