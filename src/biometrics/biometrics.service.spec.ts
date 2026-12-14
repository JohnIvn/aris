import { Test } from '@nestjs/testing';
import { DatabaseService } from '../database/database.service';
import { LoggerService } from '../logger/logger.service';
import { BiometricsService } from './biometrics.service';

describe('BiometricsService', () => {
  const client = {
    query: jest.fn(),
    release: jest.fn(),
  };
  const pool = {
    connect: jest.fn(),
    query: jest.fn(),
  };
  let service: BiometricsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    pool.connect.mockResolvedValue(client);
    pool.query.mockResolvedValue({});

    const moduleRef = await Test.createTestingModule({
      providers: [
        BiometricsService,
        { provide: DatabaseService, useValue: { getClient: () => pool } },
        { provide: LoggerService, useValue: { logSystemEvent: jest.fn() } },
      ],
    }).compile();

    service = moduleRef.get(BiometricsService);
  });

  describe('clearAuthenticator', () => {
    it('clears fingerprint ids and template data from linked user rows', async () => {
      client.query
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ rows: [{ id: 'auth-id' }] })
        .mockResolvedValueOnce({ rowCount: 1 })
        .mockResolvedValueOnce({});

      await service.clearAuthenticator({ authenticator_tag: 'auth-00001' });

      expect(client.query.mock.calls[2][0]).toContain('biometrics_id = NULL');
      expect(client.query.mock.calls[2][0]).toContain(
        'biometrics_fingerprint = NULL',
      );
    });
  });

  describe('getEnrolledBiometrics', () => {
    it('does not list cleared or unlinked fingerprint rows', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      await service.getEnrolledBiometrics();

      expect(pool.query.mock.calls[0][0]).toContain(
        'WHERE b.authenticator_tag IS NOT NULL',
      );
      expect(pool.query.mock.calls[0][0]).toContain(
        'AND b.biometrics_id IS NOT NULL',
      );
    });
  });

  describe('getSlotSummary', () => {
    it('does not count slots from cleared or unlinked fingerprint rows', async () => {
      pool.query.mockResolvedValue({ rows: [] });

      await service.getSlotSummary();

      expect(pool.query.mock.calls[0][0]).toContain(
        'WHERE authenticator_tag IS NOT NULL',
      );
    });
  });
});
