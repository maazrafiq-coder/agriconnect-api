import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { FinancingStructure, LoanComponent, LoanDocumentKind, RepaymentType } from '@prisma/client';

const MAX_MONEY = 99_999_999_999;
export const BORROWER_ROLES = ['FARMER', 'TRADER'];
const Money = { maxDecimalPlaces: 2 };

export class ChargeDto { @IsString() @MinLength(2) @MaxLength(80) label: string; @IsNumber(Money) @Min(0) @Max(MAX_MONEY) amount: number }

export class SaveProductDto {
  @IsString() @MinLength(3) @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsIn(Object.values(FinancingStructure)) structure: FinancingStructure;
  @IsOptional() @IsString() @MaxLength(80) islamicMode?: string;
  @IsArray() @ArrayMinSize(1) @IsIn(BORROWER_ROLES, { each: true }) eligibleRoles: string[];
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(60) @IsString({ each: true }) @MaxLength(80, { each: true }) eligibleCommodities: string[];
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) minAmount: number;
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) maxAmount: number;
  @IsNumber(Money) @Min(1) @Max(100) financingPct: number;
  @IsInt() @Min(1) @Max(60) minTenureMonths: number;
  @IsInt() @Min(1) @Max(60) maxTenureMonths: number;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100) annualRatePct: number;
  @IsIn(Object.values(RepaymentType)) repaymentType: RepaymentType;
  @IsOptional() @IsInt() @Min(1) @Max(12) instalmentEveryMonths?: number;
  @IsOptional() @IsNumber(Money) @Min(0) @Max(100) processingFeePct?: number;
  @IsOptional() @IsNumber(Money) @Min(0) @Max(MAX_MONEY) processingFeeFixed?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => ChargeDto) otherCharges?: ChargeDto[];
  @IsOptional() @IsString() @MaxLength(3000) eligibilityCriteria?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) @MaxLength(120, { each: true }) requiredDocuments?: string[];
  @IsOptional() @IsString() @MaxLength(2000) earlySettlementTerms?: string;
  @IsOptional() @IsString() @MaxLength(2000) lateChargeTerms?: string;
  @IsOptional() @IsBoolean() insuranceRequired?: boolean;
  @IsOptional() @IsString() @MaxLength(2000) insuranceTerms?: string;
  @IsOptional() @IsBoolean() requiresVerifiedWarehouse?: boolean;
  @IsOptional() @IsBoolean() requiresAccreditedWarehouse?: boolean;
  @IsOptional() @IsBoolean() requiresEwr?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(365) maxPriceAgeDays?: number;
}
export class ProductStatusDto { @IsIn(['ACTIVE', 'SUSPENDED', 'WITHDRAWN']) status: 'ACTIVE' | 'SUSPENDED' | 'WITHDRAWN' }

export class EligibilityDto { @IsUUID() productId: string; @IsUUID() receiptId: string }
export class SaveApplicationDto extends EligibilityDto {
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) requestedAmount: number;
  @IsInt() @Min(1) @Max(60) requestedTenureMonths: number;
  @IsString() @MinLength(3) @MaxLength(500) purpose: string;
}
export class SubmitApplicationDto {
  @Equals(true, { message: 'Confirm that these goods are not sold, listed or pledged anywhere else.' }) declaration: boolean;
  @Equals(true, { message: 'Allow this bank to see your identity details, or the bank cannot review your application.' }) kycConsent: boolean;
}
export class NoteDto { @IsString() @MinLength(3) @MaxLength(2000) note: string }
export class UploadLoanDocumentDto {
  @IsString() @MinLength(2) @MaxLength(120) label: string;
  @IsOptional() @IsIn([LoanDocumentKind.SANCTION_LETTER, LoanDocumentKind.AGREEMENT, LoanDocumentKind.OTHER]) kind?: LoanDocumentKind;
}
export class ApproveApplicationDto {
  @IsNumber(Money) @Min(1) @Max(MAX_MONEY) approvedAmount: number;
  @IsInt() @Min(1) @Max(60) approvedTenureMonths: number;
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100) annualRatePct: number;
  @IsNumber(Money) @Min(0) @Max(MAX_MONEY) processingFee: number;
  @IsOptional() @IsNumber(Money) @Min(1) @Max(MAX_MONEY) bankPricePerTon?: number;
  @IsDateString() validUntil: string;
  @IsOptional() @IsString() @MaxLength(3000) conditions?: string;
}
export class AcceptAgreementDto {
  @IsUUID() agreementDocumentId: string;
  @Equals(true, { message: 'You must accept the agreement to continue.' }) accept: boolean;
}
export class ScheduleRowDto {
  @IsDateString() dueDate: string;
  @IsNumber(Money) @Min(0) @Max(MAX_MONEY) principal: number;
  @IsNumber(Money) @Min(0) @Max(MAX_MONEY) markup: number;
  @IsOptional() @IsNumber(Money) @Min(0) @Max(MAX_MONEY) charges?: number;
}
export class PrepareDisbursementDto {
  @IsDateString() date: string;
  @IsString() @MinLength(3) @MaxLength(100) reference: string;
  @IsString() @MinLength(2) @MaxLength(60) method: string;
  @IsOptional() @IsUUID() insurancePolicyId?: string; // a policy bought through eInsurance
  @IsOptional() @IsString() @MaxLength(150) insuranceReference?: string; // or one the bank checked itself
  @IsOptional() @IsDateString() insuranceValidUntil?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ScheduleRowDto) schedule?: ScheduleRowDto[];
}
export class LoanInsuranceDto {
  @IsOptional() @IsUUID() insurancePolicyId?: string;
  @IsOptional() @IsString() @MaxLength(150) insuranceReference?: string;
  @IsOptional() @IsDateString() insuranceValidUntil?: string;
}
// Sent as a form because a proof can be attached, so the amount arrives as text.
export class ConfirmDisbursementDto { @IsDateString() preparedAt: string }
export class PaymentDto {
  @Type(() => Number) @IsNumber(Money) @Min(0.01) @Max(MAX_MONEY) amount: number;
  @IsDateString() paidOn: string;
  @IsString() @MinLength(3) @MaxLength(100) reference: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
export class SplitDto {
  @IsNumber(Money) @Min(0) principal: number;
  @IsNumber(Money) @Min(0) markup: number;
  @IsNumber(Money) @Min(0) charges: number;
}
export class VerifyPaymentDto { @IsOptional() @ValidateNested() @Type(() => SplitDto) split?: SplitDto }
export class ChargeEntryDto { @IsNumber(Money) @Min(0.01) @Max(MAX_MONEY) amount: number; @IsString() @MinLength(5) @MaxLength(500) reason: string }
export class WaiverDto extends ChargeEntryDto { @IsIn(Object.values(LoanComponent)) component: LoanComponent }
export class SettlementDto { @IsString() @MinLength(3) @MaxLength(100) reference: string }
export class PartialReleaseDto { @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) quantityTons: number; @IsOptional() @IsString() @MaxLength(500) note?: string }
export class DisputeDto { @IsString() @MinLength(3) @MaxLength(120) subject: string; @IsString() @MinLength(10) @MaxLength(3000) description: string }
export class WarehouseAccreditationDto { @IsOptional() @IsString() @MaxLength(80) accreditationNumber?: string; @IsOptional() @IsDateString() accreditationExpiresAt?: string }
export class EwrDto { @IsString() @MaxLength(60) externalEwrNumber: string }
