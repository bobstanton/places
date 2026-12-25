import { App } from "obsidian";
import { getVaultQueryAPI, isVaultQueryEnabled, waitForVaultQueryAPI } from "vaultquery/api";
import type { IVaultQueryAPI, EventRef, ParameterScope, ParameterScopeRequest } from "vaultquery/api";
import { logger as rootLogger } from "places-shared/utils";
import { getErrorMessage } from "places-shared/utils";

const logger = rootLogger.scope('VaultQuery');

const MAX_LOGGED_SQL_CHARS = 2000;

export function isProviderSnapshotError(error: unknown): error is Error & {
  tableName?: string;
  providerWait?: VaultQueryPreparingError['providerWait'];
} {
  return error instanceof Error && error.name === 'ProviderSnapshotUnavailableError';
}

export function vaultQuerySqlError(sql: string, sourcePath: string | undefined, error: unknown): Error {
  if (isProviderSnapshotError(error)) {
    return error.providerWait ? new VaultQueryPreparingError(error.message, error.providerWait) : error;
  }

  const message = getErrorMessage(error);

  logger.warn('SQL failed', {
    sourcePath,
    sql: sql.length > MAX_LOGGED_SQL_CHARS ? `${sql.slice(0, MAX_LOGGED_SQL_CHARS)} [+${sql.length - MAX_LOGGED_SQL_CHARS} chars]` : sql,
    error: message,
  });

  return new Error("VaultQuery SQL error: " + message);
}

export class VaultQueryPreparingError extends Error {
  constructor(message: string, readonly providerWait?: { tableName: string; timeoutMs: number }) {
    super(message);
    this.name = 'VaultQueryPreparingError';
  }
}

export class VaultQueryService {
  private static readonly INDEX_READINESS_CHECK_MS = 10_000;

  private readyPromise: Promise<void> | null = null;
  private ready = false;
  private databaseLostRef: EventRef | null = null;
  private readonly lifetime = new AbortController();

  private get disposed(): boolean {
    return this.lifetime.signal.aborted;
  }

  constructor(protected app: App) {}

  async initialize(): Promise<void> {
    return this.ensureReady();
  }

  protected async ensureReady(): Promise<void> {
    if (this.ready) return;
    if (this.readyPromise !== null) return this.readyPromise;

    this.readyPromise = this.doInitialize();

    try {
      await this.readyPromise;
      if (this.disposed) throw new VaultQueryPreparingError('Places was unloaded during startup.');
      this.ready = true;
    } catch (error) {
      this.readyPromise = null;

      throw error;
    }
  }

  private async doInitialize(): Promise<void> {
    const startTime = Date.now();

    logger.info('Starting initialization');

    const api = await waitForVaultQueryAPI(this.app);

    if (this.disposed) return;

    if (!api) {
      if (isVaultQueryEnabled(this.app)) {
        throw new VaultQueryPreparingError('Waiting for the VaultQuery API...');
      }

      throw new Error('VaultQuery API not available');
    }

    await this.assertDatabaseHealthy(api);
    if (this.disposed) return;

    const apiReadyTime = Date.now() - startTime;
    const indexingStatus = api.getIndexingStatus();

    logger.info(`API ready ${apiReadyTime}ms, isIndexing=${indexingStatus.isIndexing}` + (indexingStatus.progress ? `, ${indexingStatus.progress.current}/${indexingStatus.progress.total}` : ', no progress'));

    const waitStart = Date.now();

    await this.waitForReadyIndex(api);
    if (this.disposed) return;
    const waitDuration = Date.now() - waitStart;
    logger.debug(`waitForIndexing ${waitDuration}ms`);
    logger.info(`Complete in ${Date.now() - startTime}ms`);
    await this.onInitialized(api);
    this.subscribeToDatabaseEvents();
  }

  protected async waitForReadyIndex(api: IVaultQueryAPI): Promise<void> {
    while (!this.disposed) {
      try {
        await api.waitForIndexing(VaultQueryService.INDEX_READINESS_CHECK_MS, this.lifetime.signal);
      } catch (error) {
        if (this.disposed) break;
        const timedOut = error instanceof Error && 'code' in error
          ? error.code === 'VAULTQUERY_INDEX_TIMEOUT'
          : getErrorMessage(error) === 'Timed out waiting for indexing to complete';
        if (!timedOut) throw error;
        if (api.getIndexingStatus().isIndexing) continue;
        await api.waitForIndexing(0);
      }
      if (!this.disposed) return;
    }

    throw new VaultQueryPreparingError('Places was unloaded while waiting for VaultQuery.');
  }

  private async assertDatabaseHealthy(api: IVaultQueryAPI): Promise<void> {
    const health = await api.checkDatabaseHealthAsync();

    if (health.healthy) return;
    if (health.diagnostics.workerCallTimedOut === true) {
      logger.warn('Database health check timed out, proceeding with indexing checks', health.diagnostics);

      return;
    }

    throw new Error(`VaultQuery database is not healthy: ${health.error ?? 'unknown error'}`);
  }

  protected onInitialized(_api: IVaultQueryAPI): void | Promise<void> {}

  async openParameterScope(request: ParameterScopeRequest): Promise<ParameterScope> {
    if (!this.ready) {
      let canceled = false;

      request.owner.register(() => { canceled = true; });
      await this.ensureReady();
      if (canceled) throw new VaultQueryPreparingError('Parameter view was closed during startup.');
    }
    const api = this.getApi();

    if (!api) throw new Error('VaultQuery API not available');

    return api.parameters.openScope(request);
  }

  protected getApi(): IVaultQueryAPI | null {
    return getVaultQueryAPI(this.app);
  }

  protected resetState(): void {
    this.ready = false;
    this.readyPromise = null;
  }

  protected onDatabaseLost(): void {}

  private subscribeToDatabaseEvents(): void {
    if (this.databaseLostRef) return;

    const api = this.getApi();

    if (!api) return;

    this.databaseLostRef = api.on('database-lost', () => {
      logger.debug('Database lost, resetting state for lazy re-initialization');
      this.resetState();

      // Unsubscribe before clearing the ref: since VaultQuery's event bus
      // survives database recovery, leaving the listener attached and then
      // re-subscribing would accumulate a duplicate per recovery cycle.
      if (this.databaseLostRef) {
        api.off(this.databaseLostRef);
      }

      this.databaseLostRef = null;
      this.onDatabaseLost();
    });
  }

  isAvailable(): boolean {
    return this.getApi() !== null;
  }

  // The in-flight initialization, or null when the service is already usable.
  //
  // Startup is one shared wait, not per-block work: every block on a note blocks
  // on this same promise, and a caller can report it without threading state
  // through the query path. On a cold mobile start it is the larger half of what
  // a block spends before its map appears - 1.4s of a 2.2s prepare in the traces
  // behind this - which is worth naming rather than reporting as loading time.
  //
  // Null also covers "not started yet" and "a previous attempt failed", since
  // both clear `readyPromise`; the caller is expected to treat null as "do not
  // claim the index is being waited on", not as proof the index is ready.
  pendingReadiness(): Promise<void> | null {
    return this.ready ? null : this.readyPromise;
  }

  getLoadingProgress(): { current: number; total: number } | undefined {
    const status = this.getApi()?.getIndexingStatus();

    return status?.isIndexing ? status.progress : undefined;
  }

  async executeQuery(sql: string, sourcePath?: string): Promise<unknown[]> {
    await this.ensureReady();

    const api = this.getApi()!;

    try {
      return await api.query(sql, sourcePath);
    } catch (error) {
      throw vaultQuerySqlError(sql, sourcePath, error);
    }
  }

  cleanup(): void {
    this.lifetime.abort();

    if (this.databaseLostRef) {
      const api = this.getApi();

      if (api) api.off(this.databaseLostRef);
      this.databaseLostRef = null;
    }
  }
}
