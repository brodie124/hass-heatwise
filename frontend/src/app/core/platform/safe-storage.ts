// localStorage / sessionStorage can throw (private mode, blocked site data); every access goes through here.
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function localStore(): StorageLike | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function sessionStore(): StorageLike | null {
  try {
    return globalThis.sessionStorage;
  } catch {
    return null;
  }
}

export function readItem(store: StorageLike | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeItem(store: StorageLike | null, key: string, value: string): boolean {
  try {
    store?.setItem(key, value);
    return store !== null;
  } catch {
    return false;
  }
}

export function removeItem(store: StorageLike | null, key: string): void {
  try {
    store?.removeItem(key);
  } catch {
    // Storage is a convenience; nothing to recover.
  }
}
