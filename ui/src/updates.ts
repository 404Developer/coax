// Newer versions of Coax. Looking is automatic unless the viewer turns it off;
// installing never is.

import type { Net } from './engine/wasm'

export interface Updates {
  /** The newer version, or null when this is the newest. */
  check(): Promise<string | null>
  /** Missing where an app can't replace itself, which may only be known after a check. Reports how much has arrived, from 0 to 1. */
  install?(on: (part: number) => void): Promise<void>
}

/** Always the newest release's own copy. */
const LIST = 'https://github.com/404Developer/coax/releases/latest/download/latest.json'

export interface Release { version: string; android?: { url: string }; webos?: { url: string; sha256: string } }

export function newer(offered: string, own: string) {
  const [a, b] = [offered, own].map((v) => v.replace(/^v/, '').split('.').map(Number))
  if (a.length !== 3 || a.some((n) => !Number.isInteger(n))) return false
  const at = a.findIndex((n, i) => n !== b[i])
  return at !== -1 && a[at] > b[at]
}

/** For the TV apps, which read the list themselves. */
export async function latest(net: Net): Promise<Release | null> {
  // Downloads arrive packed otherwise, and only the core can unpack them.
  const reply = await net.get(LIST, { 'Accept-Encoding': 'identity' })
  if (!reply.ok) throw new Error("Coax couldn't look for updates.")
  const release = await reply.json() as Release
  return newer(release.version, __VERSION__) ? release : null
}
