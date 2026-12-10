import { IsIn, IsOptional } from 'class-validator';
import { PageDto } from './identity.dto.js';

export const notificationDeliveryStatuses = [
  'PENDING',
  'PROCESSING',
  'RETRY_WAIT',
  'DELIVERED',
  'DEAD',
] as const;

export type NotificationDeliveryStatus = (typeof notificationDeliveryStatuses)[number];

export class NotificationDeliveryQueryDto extends PageDto {
  @IsOptional()
  @IsIn(notificationDeliveryStatuses)
  status?: NotificationDeliveryStatus;
}
