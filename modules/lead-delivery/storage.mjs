/** Prefer platform-owned storage over an incidental directory inside a release. */
import path from 'node:path';
export function dataDirectory({override=process.env.LEAD_DATA_DIR,shared=process.env.FD_SHARED_DIR,cwd=process.cwd()}={}) {
  return path.resolve(override || (shared ? path.join(shared,'data') : path.join(cwd,'data')));
}
