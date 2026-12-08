-- CreateTable
CREATE TABLE "m3_notification_outbox" (
    "operationId" UUID NOT NULL,
    "workOrderId" UUID NOT NULL,
    "eventKey" VARCHAR(160) NOT NULL,
    "recipientIds" JSONB NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'READY',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" UUID,
    "leasedUntil" TIMESTAMPTZ(3),
    "deliveredCount" INTEGER,
    "skippedCount" INTEGER,
    "lastError" VARCHAR(100),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "m3_notification_outbox_pkey" PRIMARY KEY ("operationId")
);

-- CreateIndex
CREATE UNIQUE INDEX "m3_notification_outbox_eventKey_key" ON "m3_notification_outbox"("eventKey");

-- CreateIndex
CREATE INDEX "m3_notification_outbox_state_availableAt_idx" ON "m3_notification_outbox"("state", "availableAt");

-- CreateIndex
CREATE INDEX "m3_notification_outbox_workOrderId_createdAt_idx" ON "m3_notification_outbox"("workOrderId", "createdAt");

-- AddForeignKey
ALTER TABLE "m3_notification_outbox" ADD CONSTRAINT "m3_notification_outbox_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "m3_work_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Guard durable notification outbox states and lease invariants at the database boundary.
ALTER TABLE "m3_notification_outbox"
 ADD CONSTRAINT "m3_notification_outbox_attempts_check" CHECK ("attempts">=0),
 ADD CONSTRAINT "m3_notification_outbox_state_check" CHECK ("state" IN ('READY','PROCESSING','SUCCEEDED','FAILED')),
 ADD CONSTRAINT "m3_notification_outbox_lease_check" CHECK ("state"<>'PROCESSING' OR ("leaseToken" IS NOT NULL AND "leasedUntil" IS NOT NULL)),
 ADD CONSTRAINT "m3_notification_outbox_counts_check" CHECK (("deliveredCount" IS NULL OR "deliveredCount">=0) AND ("skippedCount" IS NULL OR "skippedCount">=0));
