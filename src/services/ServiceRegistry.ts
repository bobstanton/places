import type { ApiUsageOrigin } from "places-shared/services";
import { OriginScopedServices } from "./OriginScopedServices";

export class ServiceRegistry<TService> {
  private services: Map<string, TService> = new Map();

  register(name: string, service: TService): void {
    this.services.set(name.toLowerCase(), service);
  }

  get(name: string): TService | undefined {
    return this.services.get(name.toLowerCase());
  }

  has(name: string): boolean {
    return this.services.has(name.toLowerCase());
  }

  getAll(): TService[] {
    return Array.from(this.services.values());
  }

  getNames(): string[] {
    return Array.from(this.services.keys());
  }

  clear(): void {
    this.services.clear();
  }
}

export class TrackedServiceRegistry<T> extends ServiceRegistry<T> {
  private readonly raw = new ServiceRegistry<T>();
  private readonly scoped = new OriginScopedServices<T>((name, origin) => {
    const service = this.raw.get(name);

    return service === undefined ? undefined : this.wrap(service, name.toLowerCase(), origin);
  });

  constructor(private readonly wrap: (service: T, name: string, origin?: ApiUsageOrigin) => T) {
    super();
  }

  override register(name: string, service: T): void {
    this.raw.register(name, service);
    super.register(name, this.wrap(service, name.toLowerCase()));
  }

  override get(name: string, origin?: ApiUsageOrigin): T | undefined {
    return origin ? this.scoped.get(name, origin) : super.get(name);
  }

  override clear(): void {
    super.clear();
    this.raw.clear();
    this.scoped.clear();
  }
}
