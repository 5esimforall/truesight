// @ts-check

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * @param {number} h1
 * @param {number} h2
 * @param {number} h3
 * @param {number} h4
 * @returns {string}
 */
function toBase64Url128(h1, h2, h3, h4) {
  const b0 = h1 >>> 24, b1 = (h1 >>> 16) & 255, b2 = (h1 >>> 8) & 255, b3 = h1 & 255;
  const b4 = h2 >>> 24, b5 = (h2 >>> 16) & 255, b6 = (h2 >>> 8) & 255, b7 = h2 & 255;
  const b8 = h3 >>> 24, b9 = (h3 >>> 16) & 255, b10 = (h3 >>> 8) & 255, b11 = h3 & 255;
  const b12 = h4 >>> 24, b13 = (h4 >>> 16) & 255, b14 = (h4 >>> 8) & 255, b15 = h4 & 255;
  return (
    B64[b0 >> 2] + B64[((b0 & 3) << 4) | (b1 >> 4)] + B64[((b1 & 15) << 2) | (b2 >> 6)] + B64[b2 & 63] +
    B64[b3 >> 2] + B64[((b3 & 3) << 4) | (b4 >> 4)] + B64[((b4 & 15) << 2) | (b5 >> 6)] + B64[b5 & 63] +
    B64[b6 >> 2] + B64[((b6 & 3) << 4) | (b7 >> 4)] + B64[((b7 & 15) << 2) | (b8 >> 6)] + B64[b8 & 63] +
    B64[b9 >> 2] + B64[((b9 & 3) << 4) | (b10 >> 4)] + B64[((b10 & 15) << 2) | (b11 >> 6)] + B64[b11 & 63] +
    B64[b12 >> 2] + B64[((b12 & 3) << 4) | (b13 >> 4)] + B64[((b13 & 15) << 2) | (b14 >> 6)] + B64[b14 & 63] +
    B64[b15 >> 2] + B64[(b15 & 3) << 4]
  );
}

/**
 * @param {number} h
 * @returns {number}
 */
function fmix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministic 128-bit digest (MurmurHash3-x86-128 over UTF-16 code units).
 * Used only for compact persisted identity fingerprint comparison.
 * @param {string} str
 * @returns {string}
 */
export function fingerprintHash(str) {
  const len = str.length;
  let h1 = 0x239b961b ^ len;
  let h2 = 0xab0e9789 ^ len;
  let h3 = 0x38b34ae5 ^ len;
  let h4 = 0xa1e38b93 ^ len;
  const c1 = 0x239b961b, c2 = 0xab0e9789, c3 = 0x38b34ae5, c4 = 0xa1e38b93;
  const limit = len & ~7;
  let i = 0;
  while (i < limit) {
    let k1 = str.charCodeAt(i) | (str.charCodeAt(i + 1) << 16);
    let k2 = str.charCodeAt(i + 2) | (str.charCodeAt(i + 3) << 16);
    let k3 = str.charCodeAt(i + 4) | (str.charCodeAt(i + 5) << 16);
    let k4 = str.charCodeAt(i + 6) | (str.charCodeAt(i + 7) << 16);
    i += 8;

    k1 = Math.imul(k1, c1); k1 = (k1 << 15) | (k1 >>> 17); k1 = Math.imul(k1, c2); h1 ^= k1;
    h1 = (h1 << 19) | (h1 >>> 13); h1 = (h1 + h2) | 0; h1 = (Math.imul(h1, 5) + 0x561ccd1b) | 0;

    k2 = Math.imul(k2, c2); k2 = (k2 << 16) | (k2 >>> 16); k2 = Math.imul(k2, c3); h2 ^= k2;
    h2 = (h2 << 17) | (h2 >>> 15); h2 = (h2 + h3) | 0; h2 = (Math.imul(h2, 5) + 0x0bcaa747) | 0;

    k3 = Math.imul(k3, c3); k3 = (k3 << 17) | (k3 >>> 15); k3 = Math.imul(k3, c4); h3 ^= k3;
    h3 = (h3 << 15) | (h3 >>> 17); h3 = (h3 + h4) | 0; h3 = (Math.imul(h3, 5) + 0x96cd1c35) | 0;

    k4 = Math.imul(k4, c4); k4 = (k4 << 18) | (k4 >>> 14); k4 = Math.imul(k4, c1); h4 ^= k4;
    h4 = (h4 << 13) | (h4 >>> 19); h4 = (h4 + h1) | 0; h4 = (Math.imul(h4, 5) + 0x32ac3b17) | 0;
  }
  const rem = len - i;
  if (rem > 0) {
    let k1 = 0, k2 = 0, k3 = 0, k4 = 0;
    if (rem >= 7) k4 = str.charCodeAt(i + 6);
    if (rem >= 6) k3 |= str.charCodeAt(i + 5) << 16;
    if (rem >= 5) k3 |= str.charCodeAt(i + 4);
    if (rem >= 4) k2 |= str.charCodeAt(i + 3) << 16;
    if (rem >= 3) k2 |= str.charCodeAt(i + 2);
    if (rem >= 2) k1 |= str.charCodeAt(i + 1) << 16;
    k1 |= str.charCodeAt(i);

    if (rem > 6) { k4 = Math.imul(k4, c4); k4 = (k4 << 18) | (k4 >>> 14); k4 = Math.imul(k4, c1); h4 ^= k4; }
    if (rem > 4) { k3 = Math.imul(k3, c3); k3 = (k3 << 17) | (k3 >>> 15); k3 = Math.imul(k3, c4); h3 ^= k3; }
    if (rem > 2) { k2 = Math.imul(k2, c2); k2 = (k2 << 16) | (k2 >>> 16); k2 = Math.imul(k2, c3); h2 ^= k2; }
    k1 = Math.imul(k1, c1); k1 = (k1 << 15) | (k1 >>> 17); k1 = Math.imul(k1, c2); h1 ^= k1;
  }

  const byteLen = len << 1;
  h1 ^= byteLen; h2 ^= byteLen; h3 ^= byteLen; h4 ^= byteLen;
  h1 = (h1 + h2) | 0; h1 = (h1 + h3) | 0; h1 = (h1 + h4) | 0;
  h2 = (h2 + h1) | 0; h3 = (h3 + h1) | 0; h4 = (h4 + h1) | 0;
  h1 = fmix32(h1); h2 = fmix32(h2); h3 = fmix32(h3); h4 = fmix32(h4);
  h1 = (h1 + h2) | 0; h1 = (h1 + h3) | 0; h1 = (h1 + h4) | 0;
  h2 = (h2 + h1) | 0; h3 = (h3 + h1) | 0; h4 = (h4 + h1) | 0;
  return 'h1:' + toBase64Url128(h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0);
}

/**
 * Matches either current compact digest strings or legacy raw-JSON fingerprints
 * stored by v0.1.14/v0.1.15 worlds (`'[...]'`).
 * @param {string} stored
 * @param {string} current
 * @returns {boolean}
 */
export function fingerprintsMatch(stored, current) {
  return stored === current || (stored.charCodeAt(0) === 91 && fingerprintHash(stored) === current);
}
