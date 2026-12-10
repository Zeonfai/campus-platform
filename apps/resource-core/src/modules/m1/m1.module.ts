import { BookingLifecycleService } from './booking-lifecycle.service.js';
import { BookingLifecycleWorker } from './booking-lifecycle.worker.js';
import { BookingOperationsService } from './booking-operations.service.js';
import { Module } from '@nestjs/common';
import { DModule } from '../d/d.module.js';
import { M1Controller } from './m1.controller.js';
import { SchedulingService } from './scheduling.service.js';
import { M1Clock } from './m1-clock.js';
import { AttendanceWorker } from './attendance.worker.js';
import { M1ReportingService } from './reporting.service.js';
import { M1ManagementService } from './management.service.js';
@Module({
  imports: [DModule],
  controllers: [M1Controller],
  providers: [
    SchedulingService,
    M1Clock,
    AttendanceWorker,
    M1ReportingService,
    M1ManagementService,
  ],
  exports: [SchedulingService],
})
export class M1Module {}
