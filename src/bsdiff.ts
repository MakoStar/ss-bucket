import pkg from 'seek-bzip';

const bz2decode = (pkg as unknown as { decode: (data: Uint8Array) => Uint8Array }).decode;

/** 读取 off_t（sign-magnitude 编码） */
function readOff(buf: Uint8Array, offset: number): number {
  let value = 0;
  for (let i = 7; i >= 0; i -= 1) {
    value = value * 256 + (i === 7 ? buf[offset + i] & 0x7f : buf[offset + i]);
  }
  return buf[offset + 7] & 0x80 ? -value : value;
}

/** 应用 BSDIFF40 补丁 */
export function bspatch(oldBuf: Uint8Array, patch: Uint8Array): Buffer {
  if (patch.subarray(0, 8).toString() !== 'BSDIFF40') throw new Error('invalid BSDIFF40 patch');
  const ctrlLen = readOff(patch, 8);
  const diffLen = readOff(patch, 16);
  const newSize = readOff(patch, 24);
  const ctrl = Buffer.from(bz2decode(patch.subarray(32, 32 + ctrlLen)));
  const diff = Buffer.from(bz2decode(patch.subarray(32 + ctrlLen, 32 + ctrlLen + diffLen)));
  const extra = Buffer.from(bz2decode(patch.subarray(32 + ctrlLen + diffLen)));
  const out = Buffer.alloc(newSize);
  let cp = 0;
  let dp = 0;
  let ep = 0;
  let op = 0;
  let np = 0;
  while (np < newSize) {
    const addLen = readOff(ctrl, cp);
    const copyLen = readOff(ctrl, cp + 8);
    const seek = readOff(ctrl, cp + 16);
    cp += 24;
    for (let i = 0; i < addLen; i += 1) {
      out[np + i] = (oldBuf[op + i] ?? 0) + diff[dp + i];
    }
    np += addLen;
    op += addLen;
    dp += addLen;
    out.set(extra.subarray(ep, ep + copyLen), np);
    np += copyLen;
    ep += copyLen;
    op += seek;
  }
  return out;
}
