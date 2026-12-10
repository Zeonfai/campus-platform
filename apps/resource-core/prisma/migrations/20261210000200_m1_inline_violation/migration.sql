BEGIN;
ALTER TABLE m1_bookings ADD COLUMN "violationAt" TIMESTAMPTZ(3);
UPDATE m1_bookings AS b SET "violationAt" = v."occurredAt"
FROM m1_violations AS v WHERE v."bookingId" = b.id;
DROP TABLE m1_violations;
COMMIT;
