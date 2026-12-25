export class ProgressReporter {
  private onProgress?: (message: string) => void;

  constructor(onProgress?: (message: string) => void) {
    this.onProgress = onProgress;
  }

  report(percentage: number): void {
    if (!this.onProgress) return;
    this.onProgress(`Analyzing... ${percentage}%`);
  }

  reportPhase(startPercent: number, endPercent: number, phaseProgress: number): void {
    if (!this.onProgress) return;

    const phaseRange = endPercent - startPercent;
    const overallPercent = startPercent + (phaseProgress * phaseRange);
    const rounded = Math.round(overallPercent);

    this.onProgress(`Analyzing... ${rounded}%`);
  }
}
