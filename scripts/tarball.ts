/**
 * Reads an npm package tarball (.tgz) with Node built-ins only, so the package audit runs the
 * same on Linux, macOS and Windows without depending on which `tar` is on the PATH (Git Bash's
 * GNU tar, for example, reads `C:\…` as a remote host).
 *
 * npm writes ustar archives, with pax extended headers for long paths. Only regular files are
 * returned; their paths are as stored (npm's start with "package/").
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const BLOCK = 512;

export function readTarball(path: string): Map<string, Buffer> {
  const data = gunzipSync(readFileSync(path));
  const files = new Map<string, Buffer>();
  let offset = 0;
  let paxPath: string | null = null;
  while (offset + BLOCK <= data.length) {
    const header = data.subarray(offset, offset + BLOCK);
    if (header.every((b) => b === 0)) break; // end of archive
    const name = text(header, 0, 100);
    const size = parseInt(text(header, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(header[156] ?? 0);
    const prefix = header.subarray(257, 263).toString("latin1").startsWith("ustar") ? text(header, 345, 155) : "";
    const bodyStart = offset + BLOCK;
    const body = data.subarray(bodyStart, bodyStart + size);
    offset = bodyStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === "x") {
      paxPath = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString("utf8"))?.[1] ?? null;
      continue;
    }
    if (type === "g") continue; // global pax header: nothing npm relies on
    const fullPath = paxPath ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = null;
    if (type === "0" || type === "\0") files.set(fullPath, Buffer.from(body));
  }
  return files;
}

function text(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString("utf8");
}
