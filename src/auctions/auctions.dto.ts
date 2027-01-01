import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested,
} from 'class-validator';

const Money = { maxDecimalPlaces: 2 };
const Qty = { maxDecimalPlaces: 3 };
const MAX_PRICE = 999_999_999;
const MAX_QTY = 9_999_999;

export class ToleranceDto {
  @IsUUID() metricId: string;
  @IsIn(['HIGHER', 'LOWER', 'EITHER', 'SAME']) direction: 'HIGHER' | 'LOWER' | 'EITHER' | 'SAME';
  @ValidateIf((o) => o.direction !== 'SAME') @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(1_000_000) limit?: number;
}
export class RequirementDto {
  @IsUUID() metricId: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) min?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) max?: number;
}
export class SaveAuctionDto {
  @IsIn(['SELLER', 'PROCUREMENT']) type: 'SELLER' | 'PROCUREMENT';
  @IsString() @MinLength(5) @MaxLength(140) title: string;
  @IsUUID() cropId: string;
  @IsOptional() @IsString() @MaxLength(80) variety?: string;
  @IsOptional() @IsString() @MaxLength(80) stageName?: string;
  @IsString() @MinLength(1) @MaxLength(40) unit: string;
  @IsNumber(Qty) @Min(0.001) @Max(MAX_QTY) quantity: number;
  @IsOptional() @IsString() @MaxLength(80) locationCity?: string;     // procurement: where the goods are needed
  @IsOptional() @IsString() @MaxLength(80) locationProvince?: string;
  @IsOptional() @IsUUID() receiptId?: string;                          // seller auctions
  @IsOptional() @IsUUID() certificateId?: string;
  @IsOptional() @IsString() @MaxLength(1000) deliveryTerms?: string;
  @IsDateString() deliveryBy: string;
  @IsIn(['BUYER', 'SELLER']) transportBy: 'BUYER' | 'SELLER';
  @IsObject() paymentTerms: Record<string, any>;
  @IsOptional() @IsString() @MaxLength(3000) conditions?: string;
  @IsNumber(Money) @Min(0.01) @Max(MAX_PRICE) openingPrice: number;
  @IsOptional() @IsNumber(Money) @Min(0.01) @Max(MAX_PRICE) reservePrice?: number;
  @IsOptional() @IsNumber(Money) @Min(0.01) @Max(MAX_PRICE) limitPrice?: number;
  @IsNumber(Money) @Min(0.01) @Max(MAX_PRICE) increment: number;
  @IsOptional() @IsBoolean() allowPartial?: boolean;
  @IsOptional() @IsNumber(Qty) @Min(0.001) @Max(MAX_QTY) minBidQuantity?: number;
  @IsDateString() startsAt: string;
  @IsDateString() closesAt: string;
  @IsOptional() @IsInt() @Min(0) @Max(3600) extensionWindowSec?: number;
  @IsOptional() @IsInt() @Min(0) @Max(3600) extensionSec?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100) maxExtensions?: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => ToleranceDto) tolerances: ToleranceDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => RequirementDto) requirements?: RequirementDto[];
  @IsInt() @Min(1) @Max(30) inspectionDays: number;
  @IsOptional() @IsNumber(Money) @Min(0) @Max(MAX_PRICE) participantDeposit?: number;
  @IsOptional() @IsNumber(Money) @Min(0) @Max(MAX_PRICE) creatorDeposit?: number;
}
export class AuctionQueryDto {
  @IsOptional() @IsIn(['LIVE', 'UPCOMING', 'FINISHED']) phase?: 'LIVE' | 'UPCOMING' | 'FINISHED';
  @IsOptional() @IsIn(['SELLER', 'PROCUREMENT']) type?: 'SELLER' | 'PROCUREMENT';
  @IsOptional() @IsString() @MaxLength(60) category?: string;
  @IsOptional() @IsString() @MaxLength(80) search?: string;
  @IsOptional() @IsInt() @Min(1) @Max(1000) page?: number = 1;
  @IsOptional() @IsInt() @Min(1) @Max(50) limit?: number = 20;
}
export class ReasonDto { @IsString() @MinLength(5) @MaxLength(1000) reason: string }
export class ReviewAuctionDto {
  @IsIn(['APPROVE', 'REJECT']) action: 'APPROVE' | 'REJECT';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
export class JoinDto { @Equals(true, { message: 'Read and accept the auction rules to take part.' }) acceptRules: boolean }
export class PlaceBidDto {
  @IsNumber(Money) @Min(0.01) @Max(MAX_PRICE) price: number;
  @IsOptional() @IsNumber(Qty) @Min(0.001) @Max(MAX_QTY) quantity?: number;
  @IsOptional() @IsBoolean() acceptsPartial?: boolean;
  @IsOptional() @IsUUID() certificateId?: string;                      // procurement: the certified lot being offered
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
export class AwardLineDto {
  @IsUUID() bidId: string;
  @IsOptional() @IsNumber(Qty) @Min(0.001) @Max(MAX_QTY) quantity?: number;
}
export class AwardDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => AwardLineDto) awards: AwardLineDto[];
  @IsString() @MinLength(5) @MaxLength(1000) reason: string;
}
export class VoidAwardDto extends ReasonDto {
  @IsIn(['BUYER', 'SELLER', 'NONE']) faultParty: 'BUYER' | 'SELLER' | 'NONE';
  @IsOptional() @IsBoolean() forfeitDeposit?: boolean;
}

export class LotTestDto {
  @IsUUID() receiptId: string;
  @IsUUID() cropId: string;
  @IsOptional() @IsUUID() stageId?: string;
  @IsString() agencyId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @IsUUID('all', { each: true }) metricIds: string[];
  @IsDateString() preferredDate: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}
export class IssueCertificateDto {
  @IsUUID() requestId: string;
  @IsString() @MinLength(2) @MaxLength(80) variety: string;
  @IsNumber(Qty) @Min(0.001) @Max(MAX_QTY) certifiedTons: number;
  @IsDateString() sampledAt: string;
  @IsDateString() validUntil: string;
  @Equals(true, { message: 'Confirm that your laboratory took the sample itself from this warehouse lot.' }) sampledByLab: boolean;
}
export class CertificateStatusDto extends ReasonDto { @IsIn(['VALID', 'SUSPENDED', 'REVOKED']) status: 'VALID' | 'SUSPENDED' | 'REVOKED' }

export class ReportDepositDto {
  @IsDateString() paidOn: string;
  @IsString() @MinLength(3) @MaxLength(120) reference: string;
}
export class VerifyDepositDto {
  @IsIn(['VERIFY', 'REJECT']) action: 'VERIFY' | 'REJECT';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
export class DepositOutcomeDto {
  @IsIn(['REFUNDED', 'ADJUSTED', 'FORFEITED']) outcome: 'REFUNDED' | 'ADJUSTED' | 'FORFEITED';
  @IsString() @MinLength(3) @MaxLength(120) reference: string;
}

export class OpenCaseDto {
  @IsString() agencyId: string;
  @IsDateString() preferredDate: string;
  @IsString() @MinLength(5) @MaxLength(300) sampleLocation: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
export class CaseNoteDto { @IsString() @MinLength(5) @MaxLength(2000) note: string }
export class EvidenceDto { @IsString() @MinLength(2) @MaxLength(120) label: string }
export class AdjustmentDto { @IsNumber(Money) @Min(0.01) @Max(99_999_999_999) amount: number }
export class DecideCaseDto {
  @IsIn(['ACCEPT', 'ADJUST', 'VOID']) decision: 'ACCEPT' | 'ADJUST' | 'VOID';
  @IsString() @MinLength(10) @MaxLength(2000) note: string;
  @IsOptional() @IsBoolean() forfeitDeposit?: boolean;
}

export class ConfigDto {
  @IsOptional() @IsInt() @Min(5) @Max(1440) minDurationMinutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) maxDurationDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(3600) extensionWindowSec?: number;
  @IsOptional() @IsInt() @Min(0) @Max(3600) extensionSec?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100) maxExtensions?: number;
  @IsOptional() @IsInt() @Min(1) @Max(365) certificateMaxDays?: number;
  @IsOptional() @IsInt() @Min(1) @Max(30) inspectionDays?: number;
  @IsOptional() @IsInt() @Min(1) @Max(30) decisionDays?: number;
  @IsOptional() @IsInt() @Min(1) @Max(30) caseResponseDays?: number;
  @IsOptional() @IsBoolean() depositsEnabled?: boolean;
  @IsOptional() @IsUUID() depositInstitutionId?: string;
  @IsOptional() @IsString() @MaxLength(2000) depositInstructions?: string;
  @IsOptional() @IsString() @MinLength(50) @MaxLength(10000) publishedRules?: string;
}
export class RequiredMetricsDto { @IsArray() @ArrayMaxSize(40) @IsUUID('all', { each: true }) metricIds: string[] }
