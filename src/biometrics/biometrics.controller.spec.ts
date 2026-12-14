import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { BiometricsController } from './biometrics.controller';
import { BiometricsService } from './biometrics.service';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';

describe('BiometricsController', () => {
  const service = {
    clearAuthenticator: jest.fn().mockResolvedValue({ ok: true }),
  };
  let controller: BiometricsController;

  beforeEach(async () => {
    service.clearAuthenticator.mockClear();
    const moduleRef = await Test.createTestingModule({
      controllers: [BiometricsController],
      providers: [{ provide: BiometricsService, useValue: service }],
    })
      .overrideGuard(JwtCookieGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(BiometricsController);
  });

  describe('clearAuthenticator', () => {
    const data = { authenticator_tag: 'auth-00001' };

    it('allows an admin to clear an authenticator', async () => {
      await expect(
        controller.clearAuthenticator(
          { user: { id: 'admin-id', role: 'admin' } },
          data,
        ),
      ).resolves.toEqual({ ok: true });

      expect(service.clearAuthenticator).toHaveBeenCalledWith(data);
    });

    it('rejects non-admin users', () => {
      expect(() =>
        controller.clearAuthenticator(
          { user: { id: 'staff-id', role: 'staff' } },
          data,
        ),
      ).toThrow(ForbiddenException);

      expect(service.clearAuthenticator).not.toHaveBeenCalled();
    });
  });
});
