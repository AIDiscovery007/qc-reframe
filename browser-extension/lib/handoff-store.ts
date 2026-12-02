import { browser } from "wxt/browser";

const HANDOFF_TTL = 24 * 60 * 60 * 1000;

// A workspace handoff names the project and view a new or open workspace should show. It lives only in
// session storage and is read once; one queue serializes every write so a read cannot race its own store.
export function createHandoffStore() {
  let sessionWrite: Promise<unknown> = Promise.resolve();
  const sessionTask = <T,>(action: () => Promise<T>) => {
    const task = sessionWrite.catch(() => {}).then(action);
    sessionWrite = task;
    return task;
  };
  const store = (key: string, value: Record<string, unknown> & { createdAt: number }) => sessionTask(async () => {
    const all = await browser.storage.session.get(null);
    // Older versions also kept quick-panel drafts here; expired and orphaned entries go with the next handoff.
    const expired = Object.entries(all).filter(([storedKey, item]) => {
      if (storedKey.startsWith("quick:")) return true;
      const createdAt = (item as { createdAt?: number } | null)?.createdAt;
      return storedKey.startsWith("workspace:") && (!createdAt || Date.now() - createdAt > HANDOFF_TTL);
    }).map(([storedKey]) => storedKey);
    if (expired.length) await browser.storage.session.remove(expired);
    await browser.storage.session.set({ [key]: value });
  });
  const consume = (key: string) => sessionTask(async () => {
    const value = (await browser.storage.session.get(key))[key] as { createdAt: number } | undefined;
    await browser.storage.session.remove(key);
    return value && Date.now() - value.createdAt <= HANDOFF_TTL ? value : undefined;
  });
  return { store, consume };
}
