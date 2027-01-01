import type { MapDataRefreshResult } from './MapDataRefreshRunner';
import { withPlanCamera, type MapRenderPlan, type MapCameraIntent } from "places-shared/render";
import type { MapSurfaceLifecycleEvent, MapSurfaceLifecycleState } from "places-shared/map";
import type { MapRenderRequest } from "places-shared/settings";
import { isMobileHost } from "places-shared/services";
import { yieldToHost } from "places-shared/utils";

const LARGE_UPDATE_THRESHOLD = 1024;

function shouldYieldBeforeUpdate(previous: MapRenderPlan, next: MapRenderPlan): boolean {
  if (next.places.length <= LARGE_UPDATE_THRESHOLD) return false;
  if (isMobileHost()) return true;

  return previous.dataState === 'loading' && next.places.length > previous.places.length
    && previous.places.some(place => !place.metadata?.boundsAnchor);
}

export type MapSurfacePendingReason = 'awaiting-initialization' | 'awaiting-load' | 'awaiting-size' | `temporarily-unavailable:${string}` | `declined-detached:${string}`;

export interface MapSurfaceDriver {
  isAttached(): boolean;
  hasLayoutSize(): boolean;
  lifecycle(): Readonly<MapSurfaceLifecycleState>;
  onLifecycleEvent(listener: (state: Readonly<MapSurfaceLifecycleState>, event: MapSurfaceLifecycleEvent) => void): () => void;
  render(plan: MapRenderPlan): Promise<{ rendered: boolean; reason?: string }>;
  update(previous: MapRenderPlan, next: MapRenderPlan): Promise<MapDataRefreshResult>;
  applyCamera(camera: MapCameraIntent, request: MapRenderRequest): { applied: boolean; reason?: string };
  rememberFittedViewport(plan: MapRenderPlan): void;
  applyMarkerVisibility(hiddenPlaceIds: readonly string[]): void;
  rerender(reason: string): Promise<void>;
  resolveCamera(plan: MapRenderPlan): MapCameraIntent;
  warn(message: string, details?: Record<string, unknown>): void;
  debug(message: string, details?: Record<string, unknown>): void;
}

export interface MapRebuildHistory {
  attempted?: { signature: string; reason: string };
}

export interface MapSurfaceControllerOptions {
  rebuildHistory?: MapRebuildHistory;
  showRetry?: (message: string, retry: () => void) => () => void;
  // Warn when an intent stays pending this long (default 10s, aligned with the provider load timeout).
  pendingWarnMs?: number;
  preparePlan?: (plan: MapRenderPlan) => MapRenderPlan;
  onDispose?: () => void;
  scheduler?: {
    schedule(fn: () => void, ms: number): number;
    cancel(id: number): void;
  };
  now?: () => number;
  // UI side effects that must run when a plan lands on the surface (help cleanup, floating buttons).
  onPlanApplied?: (plan: MapRenderPlan) => void;
}

export interface MapSurfaceControllerState {
  desiredPlanSignature: string | null;
  appliedPlanSignature: string | null;
  fittedBoundsSignature: string | null;
  pending: { reason: MapSurfacePendingReason; since: number } | null;
  disposed: boolean;
}

export class MapSurfaceController {
  private initializingPlan: MapRenderPlan | null = null;
  private readonly history: MapRebuildHistory;
  private retryNotice?: { message: string; remove: () => void };
  private desiredPlan: MapRenderPlan | null = null;
  private appliedPlan: MapRenderPlan | null = null;
  private fittedBoundsSignature: string | null = null;
  // Signatures held after failure/non-structural decline; retried only when a new plan arrives.
  private renderFailedSignature: string | null = null;
  private declinedSignature: string | null = null;
  // Last-applied live marker-visibility deny-list key; visibility rides outside the plan signature.
  private appliedMarkerVisibilityKey: string | null = null;
  private pending: MapSurfaceControllerState['pending'] = null;
  private pendingWarnTimer: number | null = null;
  private activeReconcile: Promise<void> | null = null;
  private dirty = false;
  private disposed = false;
  private userCameraInteracted = false;
  private fittedCameraValid = false;
  private rememberedBoundsSignature: string | null = null;
  private readonly unsubscribeLifecycle: () => void;
  private readonly pendingWarnMs: number;
  private readonly scheduler: NonNullable<MapSurfaceControllerOptions['scheduler']>;
  private readonly now: () => number;

  constructor(private readonly driver: MapSurfaceDriver, private readonly options: MapSurfaceControllerOptions = {}) {
    this.history = options.rebuildHistory ?? {};
    this.pendingWarnMs = options.pendingWarnMs ?? 10000;
    this.scheduler = options.scheduler ?? {
      schedule: (fn, ms) => window.setTimeout(fn, ms),
      cancel: id => window.clearTimeout(id),
    };
    this.now = options.now ?? (() => Date.now());
    this.unsubscribeLifecycle = driver.onLifecycleEvent(() => {
      if (!this.disposed) void this.reconcile();
    });
  }

  // Every plan change enters here. Never drops intent; latest plan wins.
  setPlan(next: MapRenderPlan, meta?: { source?: string }): void {
    if (this.disposed) return;
    next = this.options.preparePlan?.(next) ?? next;
    this.desiredPlan = next;
    if (this.renderFailedSignature !== next.signature) this.renderFailedSignature = null;
    if (this.declinedSignature && this.declinedSignature !== next.signature) {
      this.declinedSignature = null;
      this.clearRetry();
    }
    this.driver.debug('map surface plan set', { source: meta?.source });
    void this.reconcile();
  }

  setMarkerVisibility(hiddenIds: readonly string[]): void {
    if (!this.desiredPlan) return;
    this.setPlan({
      ...this.desiredPlan,
      markerVisibilityHiddenIds: hiddenIds,
      runtime: { ...this.desiredPlan.runtime, markerVisibilityHiddenIds: hiddenIds },
    }, { source: 'marker-filter' });
  }

  get hasRetry(): boolean { return !!this.retryNotice; }

  restartSurface(reason: string): void {
    if (this.disposed) return;
    this.driver.debug('map surface restart', { reason });

    if (this.desiredPlan) {
      this.desiredPlan = withPlanCamera(this.desiredPlan, this.driver.resolveCamera(this.desiredPlan));
    }

    this.initializingPlan = null;
    this.clearRetry();
    this.appliedPlan = null;
    this.fittedBoundsSignature = null;
    this.fittedCameraValid = false;
    this.rememberedBoundsSignature = null;
    this.renderFailedSignature = null;
    this.declinedSignature = null;
    this.appliedMarkerVisibilityKey = null;
    void this.reconcile();
  }

  reconcile(): Promise<void> {
    if (this.disposed) return Promise.resolve();

    if (this.activeReconcile) {
      this.dirty = true;

      return this.activeReconcile;
    }

    const loop = Promise.resolve().then(async () => {
      try {
        do {
          if (this.disposed) return;
          this.dirty = false;

          await this.reconcileOnce();
        } while (this.dirty && !this.disposed);
      } finally {
        this.activeReconcile = null;
      }
    });

    this.activeReconcile = loop;

    return loop;
  }

  canRevealTrackPoint(): boolean {
    const lifecycle = this.driver.lifecycle();

    return !this.disposed && !!this.appliedPlan && lifecycle.sized && lifecycle.phase === 'loaded';
  }

  storesPlansOnly(): boolean {
    return !this.appliedPlan && !this.driver.hasLayoutSize();
  }

  getState(): Readonly<MapSurfaceControllerState> {
    return {
      desiredPlanSignature: this.desiredPlan?.signature ?? null,
      appliedPlanSignature: this.appliedPlan?.signature ?? null,
      fittedBoundsSignature: this.fittedBoundsSignature,
      pending: this.pending ? { ...this.pending } : null,
      disposed: this.disposed,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearRetry();
    this.unsubscribeLifecycle();
    this.options.onDispose?.();
    this.clearPending();
  }

  private async reconcileOnce(): Promise<void> {
    const desired = this.desiredPlan;

    if (!desired) {
      this.clearPending();

      return;
    }

    this.userCameraInteracted ||= this.driver.lifecycle().userCameraInteracted;

    if (!this.appliedPlan && !this.initializingPlan) {
      if (!this.driver.hasLayoutSize()) {
        this.setPending('awaiting-size');
        return;
      }

      if (this.renderFailedSignature === desired.signature) return;
      this.clearRetry();
      const result = await this.driver.render(desired);

      if (this.disposed) return;
      if (!result.rendered) {
        this.renderFailedSignature = desired.signature;
        this.driver.warn('map surface render failed', { reason: result.reason });
        if (result.reason !== 'superseded' && result.reason !== 'no map provider') this.offerRetry('Map rendering failed.');
        return;
      }
      this.initializingPlan = desired;
    }

    if (this.initializingPlan) {
      const phase = this.driver.lifecycle().initialization;
      if (phase && phase !== 'ready') {
        this.setPending('awaiting-initialization');
        if (phase === 'slow' || phase === 'failed') {
          this.offerRetry(phase === 'slow' ? 'Map is still loading.' : 'Map initialization failed.');
        }
        return;
      }
      const initial = this.initializingPlan;
      this.initializingPlan = null;
      this.appliedPlan = initial;
      this.fittedBoundsSignature = initial.camera.kind !== 'fit-data' || this.driver.lifecycle().sized
        ? initial.boundsSignature
        : null;
      this.fittedCameraValid = initial.camera.kind === 'fit-data' && this.driver.lifecycle().sized;
      this.planApplied(initial);
      if (this.desiredPlan !== desired || this.disposed) return;
    }

    if (!this.appliedPlan) return;
    if (this.appliedPlan.signature !== desired.signature) {
      if (this.declinedSignature === desired.signature) {
        this.clearPending();

        return;
      }

      const previous = this.appliedPlan;

      if (shouldYieldBeforeUpdate(previous, desired)) {
        await yieldToHost();

        if (this.disposed || this.appliedPlan !== previous || this.desiredPlan !== desired || desired.runtime.isStale?.()) return;
      }

      const result = await this.driver.update(previous, desired);

      if (this.disposed) return;

      if (result.refreshed) {
        this.appliedPlan = desired;
        this.planApplied(desired);
      } else if (result.status === 'requires-rebuild') {
        if (this.driver.isAttached()) {
          if (this.desiredPlan !== desired) return;
          const reason = result.reason ?? 'update declined';
          const last = this.history.attempted;
          if (last?.signature === desired.signature && last.reason === reason) {
            this.declinedSignature = desired.signature;
            this.clearPending();
            this.driver.warn('map surface repeated rebuild stopped', { reason, signature: desired.signature });
            this.offerRetry('Map update failed.');
            return;
          }
          this.history.attempted = { signature: desired.signature, reason };
          if (desired.dataState === 'loading' || this.appliedPlan.dataState === 'loading') {
            this.restartSurface('loading update declined');
            return;
          } else {
            this.driver.debug('map surface update declined; rebuilding', { reason: result.reason });
            await this.driver.rerender(result.reason ?? 'update declined');

            return;
          }
        } else {
          this.setPending(`declined-detached:${result.reason ?? 'unknown'}`);

          return;
        }
      } else if (result.status === 'temporarily-unavailable') {
        this.setPending(`temporarily-unavailable:${result.reason ?? 'unknown'}`);

        return;
      } else {
        this.driver.debug('map surface update declined; holding current surface', { reason: result.reason });
        this.declinedSignature = desired.signature;
        this.clearPending();

        return;
      }
    } else if (this.appliedPlan !== desired) {
      const completed = this.appliedPlan.dataState !== desired.dataState;
      const overlayRequestsChanged = this.appliedPlan.runtime.overlayPresetRequests !== desired.runtime.overlayPresetRequests;

      this.appliedPlan = desired;
      if (completed || overlayRequestsChanged) this.options.onPlanApplied?.(desired);
    }

    this.reconcileMarkerVisibility(this.appliedPlan);

    const applied = this.appliedPlan;

    if (applied.camera.kind === 'fit-data' && applied.dataState !== 'loading'
      && this.fittedBoundsSignature !== applied.boundsSignature) {
      const lifecycle = this.driver.lifecycle();

      if (this.userCameraInteracted || lifecycle.userCameraInteracted) {
        this.driver.debug('map surface fit skipped - user owns the camera', { boundsSignature: applied.boundsSignature });
        this.fittedBoundsSignature = applied.boundsSignature;
      } else if (lifecycle.phase !== 'loaded') {
        this.setPending('awaiting-load');

        return;
      } else if (!lifecycle.sized) {
        this.setPending('awaiting-size');

        return;
      } else {
        const result = this.driver.applyCamera(applied.camera, { config: applied.config, runtime: applied.runtime });

        this.fittedCameraValid = result.applied;

        if (result.applied) {
          this.driver.debug('map surface camera applied', { camera: applied.camera.kind, boundsSignature: applied.boundsSignature });
        } else {
          this.driver.warn('map surface camera not applied', { reason: result.reason });
        }

        this.fittedBoundsSignature = applied.boundsSignature;
      }
    }

    const lifecycle = this.driver.lifecycle();

    if (applied.camera.kind === 'fit-data' && applied.dataState !== 'loading'
      && this.fittedCameraValid && this.fittedBoundsSignature === applied.boundsSignature
      && this.rememberedBoundsSignature !== applied.boundsSignature
      && lifecycle.phase === 'loaded' && lifecycle.sized
      && !this.userCameraInteracted && !lifecycle.userCameraInteracted) {
      this.driver.rememberFittedViewport(applied);
      this.rememberedBoundsSignature = applied.boundsSignature;
    }

    this.clearPending();
  }

  private planApplied(plan: MapRenderPlan): void {
    this.clearRetry();
    if (this.history.attempted?.signature === plan.signature) delete this.history.attempted;
    this.options.onPlanApplied?.(plan);
  }

  private clearRetry(): void {
    this.retryNotice?.remove();
    this.retryNotice = undefined;
  }

  private offerRetry(message: string): void {
    if (!this.options.showRetry || this.retryNotice?.message === message) return;
    this.clearRetry();
    const remove = this.options.showRetry(message, () => {
      if (this.disposed || this.retryNotice?.remove !== remove) return;
      delete this.history.attempted;
      this.restartSurface('manual retry');
    });
    this.retryNotice = { message, remove };
  }

  // Apply the plan's live marker-visibility deny-list when it changed. A plan
  // with `undefined` ids is not a live-visibility block and leaves the map
  // untouched. Idempotent: the same key skips the driver call.
  private reconcileMarkerVisibility(plan: MapRenderPlan): void {
    const hiddenIds = plan.markerVisibilityHiddenIds;

    if (hiddenIds === undefined) return;
    const key = hiddenIds.join('');

    if (key === this.appliedMarkerVisibilityKey) return;
    this.appliedMarkerVisibilityKey = key;
    this.driver.applyMarkerVisibility(hiddenIds);
  }

  private setPending(reason: MapSurfacePendingReason): void {
    if (this.pending?.reason === reason) return;
    this.clearPending();
    this.pending = { reason, since: this.now() };
    if (reason === 'awaiting-initialization') return;
    this.pendingWarnTimer = this.scheduler.schedule(() => {
      this.pendingWarnTimer = null;
      if (!this.pending || this.disposed) return;
      const details = {
        reason: this.pending.reason,
        sinceMs: this.now() - this.pending.since,
        desiredPlan: this.desiredPlan?.signature,
        appliedPlan: this.appliedPlan?.signature,
      };
      // A surface with no layout size is not visible yet: reading-view sections
      // held offscreen (detached) or a background/display:none tab (connected but
      // 0-size). Both apply their intent the moment they are shown and the
      // ResizeObserver reports real size. Only a laid-out surface still stuck is
      // anomalous and worth a warning.
      const notLaidOut = !this.driver.hasLayoutSize();

      if (notLaidOut && (this.pending.reason === 'awaiting-size' || this.pending.reason.startsWith('declined-detached:'))) {
        this.driver.debug('map surface intent held while not laid out', details);

        return;
      }

      this.driver.warn('map surface intent pending', details);
    }, this.pendingWarnMs);
  }

  private clearPending(): void {
    if (this.pendingWarnTimer !== null) {
      this.scheduler.cancel(this.pendingWarnTimer);
      this.pendingWarnTimer = null;
    }

    this.pending = null;
  }
}
