import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { MetricsCollectorService } from './metrics-collector.service';
import { requestEgressContext } from './request-egress-context';

@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsCollectorService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const http = context.switchToHttp();
    const req = http.getRequest();
    const startTime = Date.now();
    const route = req.routeOptions?.url ?? req.routerPath ?? req.url ?? '/';
    const databaseUsage = { queryCount: 0, estimatedResultBytes: 0 };

    return new Observable((subscriber) =>
      requestEgressContext.run(databaseUsage, () =>
        next
          .handle()
          .pipe(
            tap({
              next: () => {
                const res = http.getResponse();
                this.metrics.record(
                  req.method || 'GET',
                  route,
                  res?.statusCode || 200,
                  Math.max(1, Date.now() - startTime),
                  databaseUsage,
                );
              },
              error: (err) => {
                this.metrics.record(
                  req.method || 'GET',
                  route,
                  err?.status || err?.statusCode || 500,
                  Math.max(1, Date.now() - startTime),
                  databaseUsage,
                );
              },
            }),
          )
          .subscribe(subscriber),
      ),
    );
  }
}
