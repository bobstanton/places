export function isElementNode(node: Node | null): node is Element {
  return node?.nodeType === 1;
}

export function isWorkerConstructor(value: unknown): value is new () => Worker {
  return typeof value === 'function';
}
