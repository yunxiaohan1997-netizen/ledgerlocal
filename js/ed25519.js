/* Minimal pure-JS Ed25519 signature *verifier* (RFC 8032) using BigInt + Web Crypto SHA-512.
 * Works in every Chrome that supports MV3 (no dependency on native Ed25519 support). No network, no eval. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LLEd25519 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var P = (1n << 255n) - 19n;
  var L = (1n << 252n) + 27742317777372353535851937790883648493n;

  function mod(a) { var r = a % P; return r >= 0n ? r : r + P; }
  function pow(b, e) {
    var r = 1n; b = mod(b);
    while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; }
    return r;
  }
  function inv(a) { return pow(a, P - 2n); }

  var D = mod(-121665n * inv(121666n));
  var SQRT_M1 = pow(2n, (P - 1n) / 4n);

  function recoverX(y, sign) {
    var y2 = (y * y) % P;
    var x2 = mod((y2 - 1n) * inv(D * y2 + 1n));
    if (x2 === 0n) return sign ? null : 0n;
    var x = pow(x2, (P + 3n) / 8n);
    if (mod(x * x - x2) !== 0n) x = (x * SQRT_M1) % P;
    if (mod(x * x - x2) !== 0n) return null;
    if ((x & 1n) !== BigInt(sign)) x = P - x;
    return x;
  }

  var BY = mod(4n * inv(5n));
  var BX = recoverX(BY, 0);
  var BASE = [BX, BY, 1n, mod(BX * BY)];
  var ZERO = [0n, 1n, 1n, 0n];

  function add(p, q) {
    var A = mod((p[1] - p[0]) * (q[1] - q[0]));
    var B = mod((p[1] + p[0]) * (q[1] + q[0]));
    var C = mod(2n * p[3] * q[3] * D);
    var Dd = mod(2n * p[2] * q[2]);
    var E = B - A, F = Dd - C, G = Dd + C, H = B + A;
    return [mod(E * F), mod(G * H), mod(F * G), mod(E * H)];
  }
  function mul(s, p) {
    var q = ZERO;
    while (s > 0n) { if (s & 1n) q = add(q, p); p = add(p, p); s >>= 1n; }
    return q;
  }
  function equal(p, q) {
    return mod(p[0] * q[2] - q[0] * p[2]) === 0n && mod(p[1] * q[2] - q[1] * p[2]) === 0n;
  }
  function leToInt(bytes) {
    var n = 0n;
    for (var i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
    return n;
  }
  function decode(bytes) {
    var y = leToInt(bytes);
    var sign = Number(y >> 255n);
    y &= (1n << 255n) - 1n;
    if (y >= P) return null;
    var x = recoverX(y, sign);
    if (x === null) return null;
    return [x, y, 1n, mod(x * y)];
  }
  function concat(arrs) {
    var n = 0, i; for (i = 0; i < arrs.length; i++) n += arrs[i].length;
    var out = new Uint8Array(n), o = 0;
    for (i = 0; i < arrs.length; i++) { out.set(arrs[i], o); o += arrs[i].length; }
    return out;
  }
  async function sha512(bytes) {
    var c = (typeof globalThis !== 'undefined' && globalThis.crypto) || (typeof self !== 'undefined' && self.crypto);
    return new Uint8Array(await c.subtle.digest('SHA-512', bytes));
  }

  /** @returns {Promise<boolean>} */
  async function verify(sig, msg, pub) {
    try {
      if (!(sig instanceof Uint8Array) || !(msg instanceof Uint8Array) || !(pub instanceof Uint8Array)) return false;
      if (sig.length !== 64 || pub.length !== 32) return false;
      var A = decode(pub);
      var R = decode(sig.subarray(0, 32));
      if (!A || !R) return false;
      var S = leToInt(sig.subarray(32));
      if (S >= L) return false;
      var k = leToInt(await sha512(concat([sig.subarray(0, 32), pub, msg]))) % L;
      return equal(mul(S, BASE), add(R, mul(k, A)));
    } catch (e) { return false; }
  }

  return { verify: verify };
});
