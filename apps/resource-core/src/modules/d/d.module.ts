import { AdministrationService } from './administration.service.js';
import { BookingSupportService } from './booking-support.service.js';
import { NotificationDeliveryService } from './notification-delivery.service.js';
import { NotificationDeliveryWorker } from './notification-delivery.worker.js';
import { Module } from '@nestjs/common';
import { ResourceDirectoryService } from './resource-directory.service.js';
import { ServiceIdentityService } from './service-identity.service.js';
import { DController } from './d.controller.js';
import { IdentityService } from './identity.service.js';
import { DirectoryService } from './directory.service.js';
import { SessionGuard } from './session.guard.js';

@Module({
  controllers: [DController],
  providers: [
    AdministrationService,
    BookingSupportService,
    NotificationDeliveryService,
    NotificationDeliveryWorker,
    IdentityService,
    DirectoryService,
    SessionGuard,
    ResourceDirectoryService,
    ServiceIdentityService,
  ],
  exports: [
    BookingSupportService,
    NotificationDeliveryService,
    IdentityService,
    SessionGuard,
    ResourceDirectoryService,
    ServiceIdentityService,
  ],
})
export class DModule {}
