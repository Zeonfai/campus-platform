import { Injectable, Logger, type OnModuleInit, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulingService } from './scheduling.service.js';

@Injectable()
export class AttendanceWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AttendanceWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private running: Promise<void> | undefined;
  private failed = false;
  constructor(
    private readonly scheduling: SchedulingService,
    private readonly config: ConfigService,
  ) {}
  onModuleInit(): void {
    if (this.config.get<string>('M1_WORKER_ENABLED') === 'false') return;
    const interval = Number(this.config.get<string>('M1_WORKER_INTERVAL_MS') ?? 1000);
    if (!Number.isInteger(interval) || interval < 100 || interval > 60000)
      throw new Error('M1_WORKER_INTERVAL_MS must be between 100 and 60000');
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.scheduling
        .scanAttendance()
        .then(() => {
          this.failed = false;
        })
        .catch(() => {
          if (!this.failed)
            this.logger.warn('M1 attendance scan unavailable; scheduled work remains persisted');
          this.failed = true;
        })
        .finally(() => {
          this.running = undefined;
        });
    }, interval);
    this.timer.unref();
  }
  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }
}
