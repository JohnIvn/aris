import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestEgressContext {
  queryCount: number;
  estimatedResultBytes: number;
}

export const requestEgressContext =
  new AsyncLocalStorage<RequestEgressContext>();
