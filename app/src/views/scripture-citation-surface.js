import { currentDetailIntent, isDetailIntentCurrent } from "../dom.js";

// A surface lifetime, not citation state. Completed passages can be used again
// through Study history; pending work from an earlier detail intent cannot.
export function captureScriptureSurface(ctx, element) {
  const { navigationGeneration, translationId, bookId, chapter } = ctx.state;
  const intent = currentDetailIntent();
  const isCurrent = () => element.isConnected && navigationGeneration === ctx.state.navigationGeneration &&
    translationId === ctx.state.translationId && bookId === ctx.state.bookId && chapter === ctx.state.chapter;
  return { isCurrent, isPendingCurrent: () => isCurrent() && isDetailIntentCurrent(intent) };
}
