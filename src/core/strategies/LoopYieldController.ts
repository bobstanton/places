import { sleep } from "places-shared/worker-safe";

export class LoopYieldController {
  private lastYield = Date.now();
  private yieldCount = 0;
  private yieldMs = 0;

  constructor(private readonly maxIntervalMs: number) {}

  async yieldIfNeeded(): Promise<void> {
    if (Date.now() - this.lastYield < this.maxIntervalMs) return;

    const started = Date.now();

    await sleep(0);
    this.lastYield = Date.now();
    this.yieldMs += this.lastYield - started;
    this.yieldCount++;
  }

  getStats(): { yieldCount: number; yieldMs: number } {
    return { yieldCount: this.yieldCount, yieldMs: this.yieldMs };
  }
}
