// ─── DTOs ─────────────────────────────────────────────────────────────────────
import {
  IsString, IsNumber, IsOptional, IsEnum, IsBoolean,
  IsDateString, IsArray, Min, Max, ValidateNested, IsObject, IsUUID } from 'class-validator';
import { Type } from 'class-transformer';
import { RiceStage } from '@prisma/client';

export class RiceDetailDto {
  @IsEnum(RiceStage)
  stage: RiceStage;

  @IsString()
  variety: string;

  @IsOptional() @IsBoolean()
  newCrop?: boolean;

  @IsOptional() @IsNumber()
  moisturePct?: number;

  @IsOptional() @IsNumber()
  grainLengthMm?: number;

  @IsOptional() @IsNumber() @Min(0) @Max(10)
  grainWidthMm?: number;

  @IsOptional() @IsNumber()
  brokenPct?: number;

  @IsOptional() @IsNumber() @Min(0) @Max(100)
  chalkinessPct?: number;

  @IsOptional() @IsNumber()
  purityPct?: number;

  @IsOptional() @IsNumber()
  foreignMatterPct?: number;

  @IsOptional() @IsNumber() @Min(0) @Max(100)
  millingYieldPct?: number;

  @IsOptional() @IsNumber() @Min(0) @Max(100)
  whitenessIndex?: number;
}

export class CreateProductDto {
  @IsString()
  category: string; // must match an active Category.slug — validated in ProductsService.create()

  @IsString()
  name: string;

  @IsOptional() @IsString()
  description?: string;

  @IsNumber() @Min(0)
  quantity: number;

  @IsString()
  unit: string;

  @IsNumber() @Min(0)
  askingPrice: number;

  @IsNumber() @Min(0)
  minOrderQty: number;

  @IsString()
  locationCity: string;

  @IsString()
  locationProvince: string;

  @IsOptional() @IsString()
  locationGps?: string;

  @IsOptional() @IsDateString()
  harvestDate?: string;

  @IsOptional() @IsString()
  packagingType?: string;

  @IsOptional() @IsString()
  deliveryTerms?: string;

  // Default payment terms for this listing (validated by normalizePaymentTerms).
  @IsOptional() @IsObject()
  paymentTerms?: any;

  @IsOptional()
  @ValidateNested()
  @Type(() => RiceDetailDto)
  riceDetails?: RiceDetailDto;

  // Stage of a non-rice crop; must be one of the crop catalogue's stages for this category.
  @IsOptional() @IsString()
  stageName?: string;

  // The seller's own warehouse receipt, when the goods are stored in an AgriConnect warehouse.
  // The server checks that they are free and not pledged to a bank.
  @IsOptional() @IsUUID()
  receiptId?: string;
}

export class UpdateProductDto {
  // Category and unit are deliberately NOT editable: offers and orders on
  // the listing were priced against them.
  @IsOptional() @IsString()
  name?: string;

  @IsOptional() @IsString()
  description?: string;

  @IsOptional() @IsNumber() @Min(0)
  quantity?: number;

  @IsOptional() @IsNumber() @Min(0)
  askingPrice?: number;

  @IsOptional() @IsNumber() @Min(0)
  minOrderQty?: number;

  @IsOptional() @IsString()
  locationCity?: string;

  @IsOptional() @IsString()
  locationProvince?: string;

  @IsOptional() @IsDateString()
  harvestDate?: string;

  @IsOptional() @IsString()
  packagingType?: string;

  @IsOptional() @IsString()
  deliveryTerms?: string;

  @IsOptional() @IsObject()
  paymentTerms?: any;

  @IsOptional()
  @ValidateNested()
  @Type(() => RiceDetailDto)
  riceDetails?: RiceDetailDto;

  @IsOptional() @IsString()
  stageName?: string;
}

export class ProductQueryDto {
  @IsOptional() @IsString()
  search?: string;

  @IsOptional() @IsString()
  category?: string;

  @IsOptional() @IsString()
  province?: string;

  @IsOptional() @IsString()
  city?: string;

  @IsOptional() @IsString()
  variety?: string;

  @IsOptional() @IsString()
  stage?: string;

  @IsOptional() @IsNumber() @Type(() => Number)
  minPrice?: number;

  @IsOptional() @IsNumber() @Type(() => Number)
  maxPrice?: number;

  @IsOptional() @IsBoolean() @Type(() => Boolean)
  verifiedOnly?: boolean;

  // Milestone 2B: the buyer's preferred unit (a name from GET /units/buyer).
  // When set, results carry `converted` values, and minPrice / maxPrice /
  // minQty / price sorting are interpreted per THAT unit.
  @IsOptional() @IsString()
  displayUnit?: string;

  // Minimum available quantity, in displayUnit (or the seller's unit if none).
  @IsOptional() @IsNumber() @Type(() => Number) @Min(0)
  minQty?: number;

  // Quality specification filters (rice/paddy listings with riceDetails)
  @IsOptional() @IsNumber() @Type(() => Number) @Min(0)
  maxMoisture?: number;

  @IsOptional() @IsNumber() @Type(() => Number) @Min(0)
  minGrainLength?: number;

  @IsOptional() @IsNumber() @Type(() => Number) @Min(0)
  maxBroken?: number;

  @IsOptional() @IsString()
  sortBy?: string;  // price_asc | price_desc | rating | newest

  @IsOptional() @IsNumber() @Type(() => Number) @Min(1)
  page?: number = 1;

  @IsOptional() @IsNumber() @Type(() => Number) @Min(1)
  limit?: number = 20;
}
