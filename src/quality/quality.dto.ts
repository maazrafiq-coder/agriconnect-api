import { IsString, IsOptional, IsBoolean, IsInt, Min, MaxLength, MinLength, IsIn, IsArray, ArrayMaxSize, IsNumber, Max, IsUUID } from 'class-validator';

const VALUE_TYPES = ['QUANTITATIVE', 'QUALITATIVE'] as const;

export class CreateMetricDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsIn(VALUE_TYPES as any) valueType: 'QUANTITATIVE' | 'QUALITATIVE';
  @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(40, { each: true }) allowedValues?: string[];
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}
export class UpdateMetricDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsIn(VALUE_TYPES as any) valueType?: 'QUANTITATIVE' | 'QUALITATIVE';
  @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(40, { each: true }) allowedValues?: string[];
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}
export class ReviewMetricDto extends UpdateMetricDto {
  // required for reject / request-changes so the laboratory knows what to fix
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  // Milestone 6B: on approval, also make the metric a suggested test for these crops
  // (crops where the proposing laboratory already configured it are linked automatically).
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true }) cropIds?: string[];
}
// Milestone 6B: fold a duplicate proposal into an existing approved metric.
export class MergeMetricDto {
  @IsString() targetMetricId: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
export class CreateCropDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @IsString() @MaxLength(30) cropGroup: string;
  @IsOptional() @IsString() @MaxLength(60) categorySlug?: string;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}
export class UpdateCropDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(30) cropGroup?: string;
  @IsOptional() @IsString() @MaxLength(60) categorySlug?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}
export class CreateStageDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}
export class UpdateStageDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}
export class SetCropMetricsDto {
  @IsArray() @ArrayMaxSize(100) @IsUUID('all', { each: true }) metricIds: string[];
}
export class UpsertLabServiceDto {
  @IsUUID() cropId: string;
  @IsOptional() @IsUUID() stageId?: string;   // omitted = all stages
  @IsUUID() metricId: string;
  @IsOptional() @IsString() @MaxLength(120) method?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10000000) indicativePrice?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdateLabServiceDto {
  @IsOptional() @IsString() @MaxLength(120) method?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10000000) indicativePrice?: number | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
