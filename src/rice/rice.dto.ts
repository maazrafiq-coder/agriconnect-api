import { RiceSampleType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { Equals, IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value));

/** Sent as a form with the photo, so every value arrives as text. */
export class CreateRiceScanDto {
  @IsEnum(RiceSampleType) sampleType!: RiceSampleType;
  @Trim() @IsOptional() @IsString() @MaxLength(80) sampleReference?: string;
  @Trim() @IsOptional() @IsString() @MaxLength(80) variety?: string;
  @Trim() @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 1 }) @Min(0) @Max(40) moisturePct?: number;
  @IsString() @MaxLength(120_000) measurement!: string;
  @Equals('true', { message: 'Agree to the photo being sent for analysis first.' }) consent!: string;
}
export class LinkRiceScanDto {
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsUUID() auctionId?: string;
}
export class RiceConfigDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(200) dailyLimit?: number;
  @IsOptional() @IsInt() @Min(1) @Max(730) imageRetentionDays?: number;
}
