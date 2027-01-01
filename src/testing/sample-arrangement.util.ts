import { BadRequestException } from '@nestjs/common';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { SampleArranger, SampleMethod } from '@prisma/client';

// Lab improvements M3 - how the sample reaches the laboratory, chosen by the requester with the test request.
//   who arranges it:  LAB (collects it)  |  REQUESTER (brings it to the laboratory)
//   how it travels:   SELF (own pick-up) |  TRANSPORT (a transport service) - decided by whoever arranges it, so it
//                     stays empty on a LAB arrangement until the laboratory chooses (TestingFlowService.setSampleMethod)
// This only records the choice. Nothing is booked here and no transporter is contacted: the responsible party
// confirms the transport request itself, after the quotation is approved.
export class SampleArrangementDto {
  @IsOptional() @IsEnum(SampleArranger) sampleArrangedBy?: SampleArranger;
  @IsOptional() @IsEnum(SampleMethod) sampleMethod?: SampleMethod;
  @IsOptional() @IsString() sampleTransporterId?: string; // TransportProfile.userId, the requester's preference
}

// Returns the columns to store. Requests without any choice (older screens) stay valid and show "not recorded".
export async function resolveSampleArrangement(prisma: any, dto: SampleArrangementDto) {
  const { sampleArrangedBy = null, sampleMethod = null } = dto;
  const sampleTransporterId = dto.sampleTransporterId || null;
  if (sampleArrangedBy === 'REQUESTER' ? !sampleMethod : !sampleArrangedBy && sampleMethod) throw new BadRequestException('Choose who arranges the sample and how it will travel');
  if (sampleTransporterId) {
    if (sampleArrangedBy !== 'REQUESTER' || sampleMethod !== 'TRANSPORT') throw new BadRequestException('A transporter can only be chosen when you arrange the sample with a transport service');
    const t = await prisma.transportProfile.findUnique({ where: { userId: sampleTransporterId } });
    if (!t || !t.isActive) throw new BadRequestException('That transporter is not available. Choose another one.');
  }
  return { sampleArrangedBy, sampleMethod, sampleTransporterId };
}

// Someone other than the requester travels to the sample, so they need an address.
export const needsPickupAddress = (a: SampleArrangementDto) => !!a.sampleArrangedBy && !(a.sampleArrangedBy === 'REQUESTER' && a.sampleMethod === 'SELF');

export const SAMPLE_TRANSPORTER = { select: { userId: true, companyName: true } };

export class SampleMethodDto {
  @IsEnum(SampleMethod) method: SampleMethod;
}
