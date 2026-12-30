import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { RolesGuard } from '../common/guards/roles.guard';
import { TestingController } from './testing.controller';

// The four seller routes once required a "SELLER" role that does not exist, so
// every real seller got a 403. Runs the real RolesGuard on the real metadata.
// Ownership (only requests on your own listings) is covered in testing-flow.spec.ts.
describe('seller lab-test routes: who gets past RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());
  const allowed = (route: string, role: string) => {
    const ctx = new ExecutionContextHost([{ user: { id: 'u1', role } }], TestingController, (TestingController.prototype as any)[route]);
    return guard.canActivate(ctx);
  };

  describe.each(['sellerList', 'sellerGet', 'sellerAccept', 'sellerReject'])('%s', (route) => {
    it.each(['FARMER', 'TRADER', 'MILLER', 'EXPORTER'])('allows %s', (role) => {
      expect(allowed(route, role)).toBe(true);
    });
    it.each(['BUYER', 'TRANSPORTER', 'WAREHOUSE', 'TESTING_AGENCY', 'BANK', 'INSURANCE', 'INVESTOR', 'ADMIN', 'MODERATOR'])('refuses %s', (role) => {
      expect(allowed(route, role)).toBe(false);
    });
  });

  it.each(['sellerAccept', 'sellerReject'])('%s still needs an approved account', (route) => {
    const guards = Reflect.getMetadata('__guards__', (TestingController.prototype as any)[route]).map((g: any) => g.name);
    expect(guards).toEqual(['ApprovedUserGuard', 'RolesGuard']);
  });
});
