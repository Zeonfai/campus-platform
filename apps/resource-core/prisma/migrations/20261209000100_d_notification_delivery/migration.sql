CREATE TABLE d_notification_deliveries (
    id UUID NOT NULL,
    "notificationId" UUID NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" UUID,
    "leaseUntil" TIMESTAMPTZ(3),
    "lastErrorCode" VARCHAR(80),
    "deliveredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT d_notification_deliveries_pkey PRIMARY KEY (id),
    CONSTRAINT d_notification_deliveries_notificationId_key UNIQUE ("notificationId"),
    CONSTRAINT d_notification_deliveries_notificationId_fkey FOREIGN KEY ("notificationId") REFERENCES d_notifications(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT d_notification_deliveries_status_check CHECK (status IN ('PENDING', 'PROCESSING', 'RETRY_WAIT', 'DELIVERED', 'DEAD')),
    CONSTRAINT d_notification_deliveries_attemptCount_check CHECK ("attemptCount" >= 0)
);

CREATE INDEX d_notification_deliveries_due_idx ON d_notification_deliveries(status, "nextAttemptAt", "leaseUntil");

CREATE TABLE d_notification_delivery_attempts (
    id UUID NOT NULL,
    "deliveryId" UUID NOT NULL,
    attempt INTEGER NOT NULL,
    "leaseToken" UUID NOT NULL,
    status VARCHAR(20) NOT NULL,
    "errorCode" VARCHAR(80),
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),
    CONSTRAINT d_notification_delivery_attempts_pkey PRIMARY KEY (id),
    CONSTRAINT d_notification_delivery_attempts_deliveryId_attempt_key UNIQUE ("deliveryId", attempt),
    CONSTRAINT d_notification_delivery_attempts_deliveryId_fkey FOREIGN KEY ("deliveryId") REFERENCES d_notification_deliveries(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT d_notification_delivery_attempts_attempt_check CHECK (attempt > 0),
    CONSTRAINT d_notification_delivery_attempts_status_check CHECK (status IN ('PROCESSING', 'DELIVERED', 'FAILED'))
);

CREATE INDEX d_notification_delivery_attempts_deliveryId_startedAt_idx ON d_notification_delivery_attempts("deliveryId", "startedAt");
