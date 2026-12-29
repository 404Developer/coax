// Rust keeps source paths for crash messages, which would publish the name of
// the account that built it. Both builds of the core use this.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const places = [
  [process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'cargo'],
  // Only shows up where Rust's own source is installed too.
  [process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'), 'rustup'],
  [resolve('.'), 'coax'],
]
/** For the environment of a cargo build. */
export const masked = { CARGO_ENCODED_RUSTFLAGS: places.map(([from, to]) => `--remap-path-prefix=${from}=${to}`).join('\x1f') }

/** Stops the build if a path from this computer is still in there. */
export function refusePaths(name, bytes) {
  const text = bytes.toString('latin1').toLowerCase()
  for (const path of [homedir(), homedir().replaceAll('\\', '/')]) {
    if (text.includes(path.toLowerCase())) throw new Error(`${name} still contains a path from this computer`)
  }
}
