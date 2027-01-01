// src/common/decorators/roles.decorator.ts
import { SetMetadata } from '@nestjs/common';
export const ROLES_KEY = 'roles';
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

// There is no SELLER role: these are the accounts that sell (same list as the
// frontend's src/lib/roles.js). Use as @Roles(...SELLER_ROLES).
export const SELLER_ROLES = ['FARMER', 'TRADER', 'MILLER', 'EXPORTER'];
