import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';

const Money = { maxDecimalPlaces: 2 };
const Qty = { maxDecimalPlaces: 3 };
const MAX_MONEY = 99_999_999_999;
const CATEGORIES = ['CROP', 'TRANSPORT', 'WAREHOUSE'] as const;
export type Category = (typeof CATEGORIES)[number];

export class PlotDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsNumber(Money) @Min(0.1) @Max(100_000) areaAcres: number;
  @IsOptional() @IsString() @MaxLength(120) village?: string;
  @IsString() @MinLength(2) @MaxLength(80) city: string;
  @IsString() @MinLength(2) @MaxLength(80) province: string;
  @IsOptional() @IsString() @MaxLength(60) gps?: string;
  @IsIn(['OWNED', 'LEASED', 'SHARED']) tenure: 'OWNED' | 'LEASED' | 'SHARED';
}
export class SaveInsuranceProductDto {
  @IsIn(CATEGORIES) category: Category;
  @IsString() @MinLength(3) @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsIn(['CONVENTIONAL', 'ISLAMIC']) structure: 'CONVENTIONAL' | 'ISLAMIC';
  @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) risks: string[];
  @IsOptional() @IsString() @MaxLength(1000) otherRisks?: string;
  @IsString() @MinLength(10) @MaxLength(5000) coverage: string;
  @IsString() @MinLength(5) @MaxLength(5000) exclusions: string;
  @IsOptional() @IsArray() @ArrayMaxSize(60) @IsString({ each: true }) @MaxLength(80, { each: true }) commodities?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(80, { each: true }) regions?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(3) @IsIn(['KHARIF', 'RABI', 'ZAID'], { each: true }) seasons?: string[];
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) minSumInsured: number;
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) maxSumInsured: number;
  @IsInt() @Min(1) @Max(730) minDays: number;
  @IsInt() @Min(1) @Max(730) maxDays: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100) indicativeRatePct?: number;
  @IsOptional() @IsNumber(Money) @Min(0) @Max(MAX_MONEY) minPremium?: number;
  @IsString() @MinLength(2) @MaxLength(1000) deductible: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(120, { each: true }) requiredDocuments?: string[];
  @IsString() @MinLength(10) @MaxLength(3000) claimsProcess: string;
  @IsOptional() @IsInt() @Min(1) @Max(365) claimNoticeDays?: number;
  @IsOptional() @IsString() @MaxLength(1000) areaTrigger?: string;
  @IsOptional() @IsBoolean() allowsOtherCover?: boolean;
  @IsString() @MinLength(10) @MaxLength(1000) paymentInstructions: string;
}
export class InsuranceProductStatusDto { @IsIn(['ACTIVE', 'SUSPENDED', 'WITHDRAWN']) status: 'ACTIVE' | 'SUSPENDED' | 'WITHDRAWN'; }

export class RequestDetailsDto {
  @IsOptional() @IsIn(['KHARIF', 'RABI', 'ZAID']) season?: 'KHARIF' | 'RABI' | 'ZAID';
  @IsOptional() @IsNumber(Money) @Min(0.1) @Max(100_000) areaAcres?: number;
  @IsOptional() @IsDateString() sowingDate?: string;
  @IsOptional() @IsDateString() harvestDate?: string;
  @IsOptional() @IsDateString() dispatchDate?: string;
  @IsOptional() @IsDateString() expectedDeliveryDate?: string;
  @IsOptional() @IsString() @MaxLength(200) packaging?: string;
}
export class QuoteRequestDto {
  @IsIn(CATEGORIES) category: Category;
  @IsUUID() subjectId: string; // warehouse receipt, transport booking or farm plot
  @IsOptional() @IsString() @MaxLength(80) commodity?: string; // crop cover only; otherwise read from the linked record
  @IsNumber(Qty) @Min(0.001) @Max(9_999_999) quantityTons: number;
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) declaredValue: number;
  @IsDateString() coverFrom: string;
  @IsDateString() coverTo: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) risks?: string[];
  @IsOptional() @ValidateNested() @Type(() => RequestDetailsDto) details?: RequestDetailsDto;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(5) @IsUUID(undefined, { each: true }) productIds: string[];
  @Equals(true, { message: 'Confirm that the insurers you chose may see your details.' }) consent: boolean;
}
export class InsuranceNoteDto { @IsString() @MinLength(3) @MaxLength(2000) note: string; }
export class InsuranceDocumentDto { @IsString() @MinLength(2) @MaxLength(120) label: string; }
export class QuoteDto {
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) sumInsured: number;
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) premium: number;
  @IsNumber(Money) @Min(0) @Max(MAX_MONEY) tax: number;
  @IsNumber(Money) @Min(0) @Max(MAX_MONEY) insurerFee: number;
  @IsString() @MinLength(2) @MaxLength(1000) deductible: string;
  @IsDateString() coverFrom: string;
  @IsDateString() coverTo: string;
  @IsString() @MinLength(10) @MaxLength(5000) coverage: string;
  @IsString() @MinLength(5) @MaxLength(5000) exclusions: string;
  @IsOptional() @IsString() @MaxLength(3000) conditions?: string;
  @IsDateString() validUntil: string;
}
export class SelectQuoteDto {
  @IsDateString() quotedAt: string; // the quotation the applicant read; refused when the insurer has changed it since
  @IsNumber(Money) @Min(0) platformFee: number; // the processing fee the applicant was shown
  @Equals(true, { message: 'Confirm that you have read the cover, exclusions and deductible.' }) acceptTerms: boolean;
  @IsOptional() @IsUUID() loanApplicationId?: string;
}
export class LinkLoanDto { @IsUUID() loanApplicationId: string; }
export class AcceptPolicyDto { @IsDateString() paymentDueBy: string; }
export class PremiumPaymentDto {
  @Type(() => Number) @IsNumber(Money) @Min(1) @Max(MAX_MONEY) amount: number;
  @IsDateString() paidOn: string;
  @IsString() @MinLength(3) @MaxLength(80) reference: string;
}
export class DecidePaymentDto {
  @IsIn(['RECEIVED', 'NOT_RECEIVED']) outcome: 'RECEIVED' | 'NOT_RECEIVED';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
export class IssuePolicyDto {
  @IsString() @MinLength(3) @MaxLength(80) policyNumber: string;
  @IsDateString() coverFrom: string;
  @IsDateString() coverTo: string;
}
export class CancelPolicyDto {
  @IsString() @MinLength(5) @MaxLength(1000) note: string;
  @IsOptional() @IsNumber(Money) @Min(0) @Max(MAX_MONEY) refundAmount?: number;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(80) refundReference?: string;
  @IsOptional() @IsDateString() refundedOn?: string;
}
export class ClaimDto {
  @IsIn(['INDIVIDUAL', 'AREA_EVENT']) basis: 'INDIVIDUAL' | 'AREA_EVENT';
  @IsDateString() incidentDate: string;
  @IsString() @MinLength(3) @MaxLength(40) incidentType: string;
  @IsString() @MinLength(3) @MaxLength(300) location: string;
  @IsString() @MinLength(20) @MaxLength(4000) description: string;
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) estimatedLoss: number;
}
export class ClaimDocumentDto extends InsuranceDocumentDto { @IsIn(['CLAIM_PHOTO', 'CLAIM_DOCUMENT']) kind: 'CLAIM_PHOTO' | 'CLAIM_DOCUMENT'; }
export class AssessmentDto {
  @Type(() => Number) @IsNumber(Money) @Min(0) @Max(MAX_MONEY) assessedLoss: number;
  @IsString() @MinLength(5) @MaxLength(3000) note: string;
}
export class DecideClaimDto {
  @IsIn(['APPROVE', 'PARTIAL', 'REJECT']) decision: 'APPROVE' | 'PARTIAL' | 'REJECT';
  @IsOptional() @IsNumber(Money) @Min(1) @Max(MAX_MONEY) amount?: number;
  @IsString() @MinLength(5) @MaxLength(3000) reason: string;
}
export class SettleClaimDto {
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) amount: number;
  @IsDateString() paidOn: string;
  @IsString() @MinLength(3) @MaxLength(80) reference: string;
}
export class ComplaintDto {
  @IsString() @MinLength(5) @MaxLength(150) subject: string;
  @IsString() @MinLength(10) @MaxLength(3000) description: string;
  @IsOptional() @IsUUID() claimId?: string;
}
export class FeeReferenceDto { @IsString() @MinLength(3) @MaxLength(80) reference: string; }
export class DecideFeeDto {
  @IsIn(['PAID', 'NOT_RECEIVED', 'WAIVED']) outcome: 'PAID' | 'NOT_RECEIVED' | 'WAIVED';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
export class InsuranceConfigDto {
  @IsOptional() @IsBoolean() feeEnabled?: boolean;
  @IsOptional() @IsNumber(Money) @Min(0) @Max(100_000) feeAmount?: number;
  @IsOptional() @IsString() @MaxLength(1000) @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)) feeInstructions?: string;
  @IsOptional() @IsNumber() @Min(5) @Max(500) valueFlagPct?: number;
  @IsOptional() @IsString() @MinLength(20) @MaxLength(4000) notice?: string;
}
