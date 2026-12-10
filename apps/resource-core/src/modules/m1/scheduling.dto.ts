import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  Matches,
} from 'class-validator';
import { PageDto } from '../d/identity.dto.js';

export class IntervalDto {
  @IsISO8601({ strict: true, strictSeparator: true })
  startsAt!: string;
  @IsISO8601({ strict: true, strictSeparator: true })
  endsAt!: string;
}
export class BookingDto extends IntervalDto {
  @IsString() @Length(1, 100) seatId!: string;
}
export class CheckInDto {
  @IsString() @Matches(/^[A-F0-9]{16}$/) code!: string;
}
export class ReportDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @IsOptional() @IsString() @Length(1, 200) cursor?: string;
  @IsISO8601({ strict: true, strictSeparator: true }) startsAt!: string;
  @IsISO8601({ strict: true, strictSeparator: true }) endsAt!: string;
  @IsOptional() @IsString() @Length(1, 100) roomId?: string;
}
export class AvailabilityDto extends PageDto {
  @IsISO8601({ strict: true, strictSeparator: true }) startsAt!: string;
  @IsISO8601({ strict: true, strictSeparator: true }) endsAt!: string;
  @IsOptional() @IsString() @Length(1, 100) roomId?: string;
  @IsOptional() @IsIn(['NONE', 'FIXED', 'RAIL']) powerType?: 'NONE' | 'FIXED' | 'RAIL';
}
export class ReasonDto {
  @IsString() @Length(1, 1000) reason!: string;
}
export class ResourceCommandDto extends ReasonDto {
  @IsUUID() operationId!: string;
  @IsInt() @Min(1) @Max(2147483647) revision!: number;
  @IsString() @Length(1, 100) actorId!: string;
}
export class OccupancyDto extends ResourceCommandDto {
  @IsString() @Length(1, 100) roomId!: string;
  @IsISO8601({ strict: true, strictSeparator: true }) startsAt!: string;
  @IsISO8601({ strict: true, strictSeparator: true }) endsAt!: string;
}

export class MaintenanceDto extends ResourceCommandDto {
  @IsString() @Length(1, 100) roomId!: string;
  @IsISO8601({ strict: true, strictSeparator: true }) startsAt!: string;
}

export class CheckInDto {
  @IsString() @Length(8, 8) code!: string;
}
export class OperationsQueryDto extends PageDto {
  @IsISO8601({ strict: true, strictSeparator: true }) startsAt!: string;
  @IsISO8601({ strict: true, strictSeparator: true }) endsAt!: string;
  @IsOptional() @IsString() @Length(1, 100) roomId?: string;
}
