import { IsBoolean, IsDateString, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { InstitutionMemberRole } from '@prisma/client';

export class SaveInstitutionDto {
  @IsString() @MinLength(3) @MaxLength(150) name: string;
  @IsString() @MinLength(3) @MaxLength(80) licenceNumber: string;
  @IsString() @MinLength(2) @MaxLength(120) licenceAuthority: string;
  @IsDateString() licenceExpiresAt: string;
  @IsOptional() @IsString() @MaxLength(80) registrationNumber?: string;
  @IsString() @MinLength(5) @MaxLength(300) address: string;
  @IsString() @MinLength(2) @MaxLength(80) city: string;
  @IsString() @MinLength(2) @MaxLength(120) contactName: string;
  @IsEmail() contactEmail: string;
  @IsString() @MinLength(7) @MaxLength(25) contactPhone: string;
  @IsBoolean() offersConventional: boolean;
  @IsBoolean() offersIslamic: boolean;
}
export class DocumentDto {
  @IsString() @MinLength(2) @MaxLength(80) docType: string;
  @IsOptional() @IsDateString() expiresAt?: string;
}
export class AddMemberDto {
  // Phone, email or AgriConnect ID of a person who already has an approved account of the same type.
  @IsString() @MinLength(3) @MaxLength(120) identifier: string;
  @IsIn(Object.values(InstitutionMemberRole)) memberRole: InstitutionMemberRole;
}
export class UpdateMemberDto {
  @IsOptional() @IsIn(Object.values(InstitutionMemberRole)) memberRole?: InstitutionMemberRole;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class DecideInstitutionDto {
  @IsIn(['APPROVE', 'REJECT', 'REQUEST_INFO', 'SUSPEND', 'REINSTATE']) action: 'APPROVE' | 'REJECT' | 'REQUEST_INFO' | 'SUSPEND' | 'REINSTATE';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
export class ReviewDocumentDto {
  @IsIn(['ACCEPTED', 'REJECTED']) status: 'ACCEPTED' | 'REJECTED';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}
