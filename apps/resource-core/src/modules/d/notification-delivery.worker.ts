import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  NOTIFICATION_DELIVERY_PROVIDER,
  NOTIFICATION_RECIPIENT_RESOLVER,
  NotificationDeliveryService,
  type NotificationDeliveryProvider,
  type NotificationRecipientResolver,
} from './notification-delivery.service.js';

@Injectable()
export class NotificationDeliveryWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationDeliveryWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private running: Promise<void> | undefined;
  private missingAdapterLogged = false;

  constructor(
    private readonly deliveries: NotificationDeliveryService,
    @Optional()
    @Inject(NOTIFICATION_RECIPIENT_RESOLVER)
    private readonly configuredRecipientResolver?: NotificationRecipientResolver,
    @Optional()
    @Inject(NOTIFICATION_DELIVERY_PROVIDER)
    private readonly configuredProvider?: NotificationDeliveryProvider,
  ) {}

  onModuleInit(): void {
    const tick = () => {
      if (this.running) return;
      if (!this.configuredRecipientResolver || !this.configuredProvider) {
        if (!this.missingAdapterLogged) {
          this.logger.warn(
            'Notification delivery adapters are not configured; queued items remain pending',
          );
          this.missingAdapterLogged = true;
        }
        return;
      }
      this.running = this.deliveries
        .processDue(this.configuredRecipientResolver, this.configuredProvider)
        .then(() => undefined)
        .catch(() => this.logger.warn('Notification delivery scan failed; due items will retry'))
        .finally(() => {
          this.running = undefined;
        });
    };
    this.timer = setInterval(tick, 5000);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }
}
