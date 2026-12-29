import { MetricsCollectorService } from './metrics-collector.service';

describe('MetricsCollectorService database egress', () => {
  it('aggregates estimated result bytes by normalized route', () => {
    const metrics = new MetricsCollectorService();

    metrics.record('GET', '/approvals?status=pending', 200, 20, {
      queryCount: 3,
      estimatedResultBytes: 1200,
    });
    metrics.record('GET', '/approvals?status=approved', 200, 25, {
      queryCount: 2,
      estimatedResultBytes: 800,
    });

    expect(metrics.getDatabaseEgress()).toMatchObject({
      totalEstimatedResultBytes: 2000,
      totalQueries: 5,
      routes: [
        {
          method: 'GET',
          path: '/approvals',
          requests: 2,
          queryCount: 5,
          estimatedResultBytes: 2000,
        },
      ],
    });
  });

  it('includes background database transfers as separate entries', () => {
    const metrics = new MetricsCollectorService();

    metrics.recordBackgroundDatabaseEgress('database-backup', 4096);

    expect(metrics.getDatabaseEgress().routes).toContainEqual({
      method: 'BACKGROUND',
      path: '/database-backup',
      requests: 1,
      queryCount: 0,
      estimatedResultBytes: 4096,
    });
  });
});
