import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';

// These hashes were made by bcrypt 5.1.1, the version in use when the first
// accounts were created. Never regenerate them: they prove that people can
// still sign in with the password they already have after a bcrypt upgrade.
// The passwords are invented and belong to no account.
const SAVED = [
  ['plain', 'Old-Example-Pass1', '$2b$10$KIjJ0b0o.2hU8GBO5XvQnuZheSUkYE5XPhPADpC4xt0FHIHuujTR2'],
  ['Urdu letters', 'Purana-پاسورڈ-1', '$2b$10$C7I4.92uGWLTZGx06WvSrOmqpHgwbmI2rPgQwqSXfZcjgmVIPjuDC'],
] as const;

describe('sign-in with a password hash saved by bcrypt 5', () => {
  const login = (passwordHash: string, password: string) => {
    const user = { id: 'u1', phoneNumber: '+9230', email: null, role: 'BUYER', kycStatus: 'APPROVED', isActive: true, passwordHash };
    const prisma: any = {
      user: { findFirst: jest.fn().mockResolvedValue(user), update: jest.fn().mockResolvedValue(user) },
      refreshToken: { create: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    const env: Record<string, any> = { JWT_SECRET: 's'.repeat(32), OTP_DEV_MODE: false };
    const service = new AuthService(prisma, { sign: () => 'jwt' } as any, { get: (k: string) => env[k] } as any);
    return service.login({ identifier: '+9230', password } as any);
  };

  it.each(SAVED)('accepts the right password (%s)', async (_name, password, hash) => {
    await expect(login(hash, password)).resolves.toMatchObject({ accessToken: 'jwt' });
  });

  it.each(SAVED)('refuses a wrong password (%s)', async (_name, password, hash) => {
    await expect(login(hash, `${password}x`)).rejects.toThrow(UnauthorizedException);
  });
});
