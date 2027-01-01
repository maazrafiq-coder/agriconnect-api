import { NotificationType } from '@prisma/client';

// Milestone 8. Types a person may mute. Everything else (orders, payments,
// KYC, loans/liens, system notices) always arrives, because missing one can
// cost money or block a transaction.
export const MUTABLE_TYPES: NotificationType[] = [
  NotificationType.OFFER_RECEIVED, NotificationType.OFFER_ACCEPTED, NotificationType.OFFER_REJECTED,
  NotificationType.TESTING_UPDATE, NotificationType.TRANSPORT_UPDATE, NotificationType.WAREHOUSE_UPDATE, NotificationType.ANALYSIS_UPDATE,
];

export const isMutable = (t: NotificationType) => MUTABLE_TYPES.includes(t);
