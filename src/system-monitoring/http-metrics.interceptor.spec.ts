import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, Observable } from 'rxjs';
import { HttpMetricsInterceptor } from './http-metrics.interceptor';
import { MetricsCollectorService } from './metrics-collector.service';
import { requestEgressContext } from './request-egress-context';

describe('HttpMetricsInterceptor database egress', () => {
  it('records database results under the active HTTP route', async () => {
    const metrics = new MetricsCollectorService();
    const interceptor = new HttpMetricsInterceptor(metrics);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET',
          url: '/audit',
          routeOptions: { url: '/audit' },
        }),
        getResponse: () => ({ statusCode: 200 }),
      }),
    } as ExecutionContext;
    const next: CallHandler = {
      handle: () =>
        new Observable((subscriber) => {
          const usage = requestEgressContext.getStore();
          if (usage) {
            usage.queryCount += 4;
            usage.estimatedResultBytes += 4_500_000;
          }
          subscriber.next({});
          subscriber.complete();
        }),
    };

    await lastValueFrom(interceptor.intercept(context, next));

    expect(metrics.getDatabaseEgress().routes).toContainEqual({
      method: 'GET',
      path: '/audit',
      requests: 1,
      queryCount: 4,
      estimatedResultBytes: 4_500_000,
    });
  });
});
