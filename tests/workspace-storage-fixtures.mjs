// Synthetic storage scheduling only. No browser profile or filesystem access.
export function createWorkspaceTestLocks() {
  const queues = new Map();
  return { request(name, _options, callback) {
    const operation = (queues.get(name) || Promise.resolve()).then(() => callback({ name, mode: "exclusive" }));
    queues.set(name, operation.catch(() => {}));
    return operation;
  } };
}
