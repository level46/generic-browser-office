/** Reading files piece by piece and writing binary data, for the video formats. No DOM. */

/** Reads ranges of a Blob, keeping the last few pieces (files can be gigabytes, so never all of it). */
export class BlobReader {
  constructor(blob, window = 4 * 1024 * 1024) {
    this.blob = blob;
    this.size = blob.size;
    this.window = window;
    this.kept = [];
  }
  async read(off, len) {
    len = Math.max(0, Math.min(len, this.size - off));
    const hit = this.kept.find((k) => off >= k.off && off + len <= k.off + k.data.length);
    if (hit) return hit.data.subarray(off - hit.off, off - hit.off + len);
    const want = Math.min(this.size - off, Math.max(len, this.window));
    const data = new Uint8Array(await this.blob.slice(off, off + want).arrayBuffer());
    this.kept.unshift({ off, data });
    this.kept.length = Math.min(this.kept.length, 3);
    return data.subarray(0, len);
  }
}

/** A growing byte buffer, big-endian like MP4 and WebM. */
export class Writer {
  constructor(size = 1024) { this.buf = new Uint8Array(size); this.view = new DataView(this.buf.buffer); this.len = 0; }
  room(n) {
    if (this.len + n <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.len + n));
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }
  u8(v) { this.room(1); this.buf[this.len++] = v; return this; }
  u16(v) { this.room(2); this.view.setUint16(this.len, v); this.len += 2; return this; }
  u24(v) { return this.u8((v >>> 16) & 255).u16(v & 65535); }
  u32(v) { this.room(4); this.view.setUint32(this.len, v); this.len += 4; return this; }
  i32(v) { this.room(4); this.view.setInt32(this.len, v); this.len += 4; return this; }
  u64(v) { return this.u32(Math.floor(v / 2 ** 32)).u32(v % 2 ** 32); }
  f64(v) { this.room(8); this.view.setFloat64(this.len, v); this.len += 8; return this; }
  str(s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); return this; }
  bytes(b) { this.room(b.length); this.buf.set(b, this.len); this.len += b.length; return this; }
  zeros(n) { this.room(n); this.buf.fill(0, this.len, this.len + n); this.len += n; return this; }
  done() { return this.buf.slice(0, this.len); }
}

export const toBytes = (b) => (b instanceof Uint8Array ? b : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b));

/** Collects encoded data and hands it to the browser as Blobs now and then, which it can keep on disk. */
export class BlobSink {
  constructor() { this.blobs = []; this.parts = []; this.pending = 0; this.size = 0; }
  add(bytes) {
    this.parts.push(bytes);
    this.pending += bytes.length;
    const at = this.size;
    this.size += bytes.length;
    if (this.pending > 16 * 1024 * 1024) this.flush();
    return at;
  }
  flush() {
    if (this.parts.length) this.blobs.push(new Blob(this.parts));
    this.parts = [];
    this.pending = 0;
  }
  list() { this.flush(); return this.blobs; }
}
