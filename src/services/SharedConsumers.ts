export class SharedConsumers<T> extends Set<T> {
  readonly controller = new AbortController();

  join(item: T, signal?: AbortSignal): () => void {
    this.add(item);
    const withdraw = () => {
      this.delete(item);
      if (!this.size) this.controller.abort();
    };

    if (signal?.aborted) withdraw();
    else signal?.addEventListener('abort', withdraw, { once: true });

    return () => {
      signal?.removeEventListener('abort', withdraw);
      this.delete(item);
    };
  }
}
