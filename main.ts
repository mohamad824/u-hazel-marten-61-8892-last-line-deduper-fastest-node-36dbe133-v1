// @ts-nocheck
const fs = require('fs');
const path = require('path');

function run() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

  const files = fs.readdirSync(inputDir).filter(f => f.endsWith('.in'));
  const inFile = path.join(inputDir, files[0]);
  const id = path.basename(files[0], '.in');
  const outFile = path.join(outputDir, id + '.out');

  const buf = fs.readFileSync(inFile);
  const n = buf.length;

  // single line / tiny fast path
  if (n === 0) {
    fs.writeFileSync(outFile, Buffer.alloc(0));
    return;
  }
  // ensure output dir
  try { fs.mkdirSync(outputDir, { recursive: true }); } catch (e) {}

  // find number of lines and line boundaries; handle trailing single LF
  // We'll scan backward.

  // Count lines
  // input ends with single trailing LF. Lines are separated by LF. Last "line" before final LF.
  // We treat each segment between LFs as a line; final trailing empty not a line.

  // Fast path: single line (no LF except trailing)
  let lfCount = 0;
  for (let i = 0; i < n; i++) if (buf[i] === 10) lfCount++;
  if (lfCount <= 1) {
    // one line (or empty file handled). Write as-is.
    fs.writeFileSync(outFile, buf);
    return;
  }

  // Table sizing: estimate lines = lfCount. table size power of two >= 2*lines
  const lines = lfCount; // each LF terminates a line
  let tableSize = 1;
  while (tableSize < lines * 2) tableSize <<= 1;
  if (tableSize < 16) tableSize = 16;

  // typed arrays
  const tstart = new Int32Array(tableSize);
  const tlen = new Int32Array(tableSize);
  // sentinel: tlen 0 means empty; but lines can be empty (length 0). Use separate used flag? Use tstart -1 for empty.
  for (let i = 0; i < tableSize; i++) tstart[i] = -1;

  // kept flags per line index (0..lines-1). We'll store line starts/lengths in arrays? That's lines arrays. Could be large but okay. Use Int32Array for starts and lengths.
  const lineStart = new Int32Array(lines);
  const lineLen = new Int32Array(lines);

  // First pass backward: identify lines
  // line i from end: we'll fill from last line index.
  // Walk backward.
  let idx = lines - 1;
  let pos = n; // position after last char (before trailing LF? trailing LF at n-1)
  // Actually input ends with LF. Last line is before last LF.
  // We'll parse: start from end.
  // cursor points to one past current line's end (exclusive). Lines separated by LF.
  let cur = n; // exclusive end of current line region (points at LF or end)
  // We process from last line upward.
  // Find previous LF.
  let i = n - 1;
  // skip trailing LF
  // line content is between previous LF+1 and i (inclusive) where i is position of LF-1? Let's do standard.
  // We'll iterate: each line ends at a LF. Walk backward finding LFs.
  let lineIndex = lines - 1;
  let end = n - 1; // index of trailing LF
  // We'll scan backward
  let j = n - 2; // start scanning content from before trailing LF
  // Actually easier: split by walking.
  // Use a cursor p starting at n (one past end). Move backward.
  let p = n;
  // p is exclusive end of current line (points at LF that terminated it, or n)
  // We need to handle trailing LF: the last line's terminator is at n-1.
  while (lineIndex >= 0) {
    // find LF before p-1? line content is from (prevLF+1) to (p-1) but if p points at LF terminator, content ends at p-1 exclusive? 
    // Let's define: line content bytes are [start, start+len). Terminator LF at start+len.
    // We'll find terminator index t = p-1 if buf[p-1]===10 else ... but p starts n, buf[n-1]=10.
    // terminator for current line:
    let term = p - 1;
    // term should be LF
    // find start of line: previous LF +1
    let start = term; // search backward
    // find previous LF
    let q = term - 1;
    while (q >= 0 && buf[q] !== 10) q--;
    start = q + 1;
    const len = term - start;
    lineStart[lineIndex] = start;
    lineLen[lineIndex] = len;
    p = start; // next iteration starts searching from start-1? Actually next line terminator is q.
    // set p to q+1? We'll set p = start (so term = start-1 which is the LF). But if start==0, term=-1 invalid.
    // Better: set p = start; then term = p-1 = start-1. If start>0, buf[start-1] should be LF. Good. If start==0, loop ends.
    lineIndex--;
    if (start === 0) {
      // done; but ensure lineIndex -1
      // if there was content before? If start 0 and term 0? means first line empty? handle
      break;
    }
    p = start;
  }
  // If lineIndex not -1, means first line had no leading? Actually handled.

  // Now dedup backward: process lines from last to first.
  // kept array
  const kept = new Uint8Array(lines);
  // We'll mark kept.
  for (let li = lines - 1; li >= 0; li--) {
    const s = lineStart[li];
    const l = lineLen[li];
    let h;
    if (l <= 64) {
      h = 0x811c9dc5 >>> 0;
      for (let i = 0; i < l; i++) {
        h ^= buf[s + i];
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      h ^= l;
      h = Math.imul(h, 0x5bd1e995) >>> 0;
      h ^= h >>> 15;
      h = h >>> 0;
    } else {
      h = hashLine(buf, s, l);
    }
    // probe
    let slot = h & (tableSize - 1);
    let found = false;
    while (tstart[slot] !== -1) {
      if (tlen[slot] === l && bufCompare(buf, tstart[slot], s, l)) {
        found = true;
        break;
      }
      slot = (slot + 1) & (tableSize - 1);
    }
    if (!found) {
      // insert
      tstart[slot] = s;
      tlen[slot] = l;
      kept[li] = 1;
    }
  }

  // Build output forward: for li 0..lines-1 if kept, copy line + LF.
  // Need total size.
  let outSize = 0;
  for (let li = 0; li < lines; li++) {
    if (kept[li]) outSize += lineLen[li] + 1;
  }
  const out = Buffer.allocUnsafe(outSize);
  let o = 0;
  for (let li = 0; li < lines; li++) {
    if (kept[li]) {
      const s = lineStart[li];
      const l = lineLen[li];
      buf.copy(out, o, s, s + l);
      o += l;
      out[o++] = 10;
    }
  }
  fs.writeFileSync(outFile, out);
}

function hashLine(buf, s, l) {
  // fast hash
  if (l === 0) return 0x9e3779b9;
  if (l <= 64) {
    let h = 0x811c9dc5 >>> 0;
    for (let i = 0; i < l; i++) {
      h ^= buf[s + i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= l;
    h = Math.imul(h, 0x5bd1e995) >>> 0;
    h ^= h >>> 15;
    return h >>> 0;
  }
  // long: length + sampled
  let h = (l * 0x9e3779b1) >>> 0;
  // start 8
  const n = l;
  for (let i = 0; i < 8 && i < n; i++) { h = (h * 31 + buf[s+i]) >>> 0; }
  // middle
  const mid = (n >> 1);
  for (let i = 0; i < 8 && mid + i < n; i++) { h = (h * 31 + buf[s + mid + i]) >>> 0; }
  // end
  const end = n - 8;
  const e0 = end < 0 ? 0 : end;
  for (let i = 0; i < 8 && e0 + i < n; i++) { h = (h * 31 + buf[s + e0 + i]) >>> 0; }
  // strides
  const stride = Math.max(1, Math.floor(n / 16));
  for (let k = 0; k < 8; k++) {
    const pos = k * stride;
    if (pos < n) h = (h * 31 + buf[s + pos]) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function bufCompare(buf, a, b, l) {
  for (let i = 0; i < l; i++) {
    if (buf[a + i] !== buf[b + i]) return false;
  }
  return true;
}

run();
process.exit(0);
