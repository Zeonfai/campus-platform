BEGIN;
ALTER TABLE m1_bookings ADD COLUMN "checkedInAt" TIMESTAMPTZ(3), ADD COLUMN "nextActionAt" TIMESTAMPTZ(3);
UPDATE m1_bookings SET "nextActionAt" = "startsAt" - interval '15 minutes' WHERE status='BOOKED' AND "startsAt">CURRENT_TIMESTAMP;
UPDATE m1_bookings SET "nextActionAt" = "endsAt" WHERE status='CHECKED_IN';
CREATE INDEX "m1_bookings_nextActionAt_id_idx" ON m1_bookings ("nextActionAt",id);
CREATE TABLE m1_room_codes (
  "roomId" VARCHAR(100) NOT NULL REFERENCES d_rooms(id) ON DELETE CASCADE ON UPDATE CASCADE,
  day CHAR(10) NOT NULL, code CHAR(16) NOT NULL UNIQUE,
  PRIMARY KEY ("roomId",day), CHECK (day ~ '^\d{4}-\d{2}-\d{2}$'), CHECK (code ~ '^[A-F0-9]{16}$')
);
CREATE TABLE m1_violations (
  "bookingId" UUID PRIMARY KEY REFERENCES m1_bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "occurredAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE TABLE m1_reminders (
  id UUID PRIMARY KEY, "bookingId" UUID NOT NULL REFERENCES m1_bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  kind VARCHAR(30) NOT NULL CHECK (kind IN ('BEFORE_START','MISSING_CHECK_IN','NO_SHOW')),
  state VARCHAR(20) NOT NULL DEFAULT 'WAITING_D' CHECK (state IN ('WAITING_D','CANCELLED')),
  "dueAt" TIMESTAMPTZ(3) NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("bookingId",kind)
);
CREATE INDEX "m1_reminders_state_id_idx" ON m1_reminders (state,id);
COMMIT;
