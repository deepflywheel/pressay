export async function reconcileOrderProjection<Projection>(input: {
  readonly load: () => Promise<Projection | null>;
  readonly shouldReconcile: (projection: Projection) => boolean;
  readonly reconcile: (projection: Projection) => Promise<void>;
}): Promise<Projection | null> {
  const initial = await input.load();
  if (initial === null || !input.shouldReconcile(initial)) return initial;
  try {
    await input.reconcile(initial);
  } catch {
    return initial;
  }
  return (await input.load()) ?? initial;
}
