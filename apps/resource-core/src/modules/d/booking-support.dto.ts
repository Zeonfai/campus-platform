import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class BookingPolicyDto {
  @IsInt() @Min(1) @Max(24) maxHours!: number;
  @IsInt() @Min(1) @Max(2147483646) revision!: number;
  @IsInt() @Min(0) @Max(60) checkInBeforeMinutes!: number;
  @IsInt() @Min(0) @Max(60) reminderBeforeMinutes!: number;
  @IsInt() @Min(0) @Max(59) reminderAfterMinutes!: number;
  @IsInt() @Min(1) @Max(60) noShowAfterMinutes!: number;
}

export class DispatchInternalNotificationsDto {
  @IsUUID() operationId!: string;
  @IsIn(['M2', 'M3']) sourceModule!: 'M2' | 'M3';
  @IsString()
  @Length(1, 100)
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  sourceId!: string;
  @IsString()
  @Length(3, 160)
  @Matches(/^[A-Za-z0-9][A-Za-z0-9:._-]*$/)
  eventKey!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @Length(1, 100, { each: true })
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, { each: true })
  recipientIds!: string[];
  @Transform(trim) @IsString() @Length(1, 200) title!: string;
  @Transform(trim) @IsString() @Length(1, 1000) body!: string;
}
