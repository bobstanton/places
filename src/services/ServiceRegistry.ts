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
