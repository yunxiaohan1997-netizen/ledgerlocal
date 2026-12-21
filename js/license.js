/* Offline license verification.
 * Key format:  LL-PRO-<base64url( signature[64] || payloadJSON )>
 * The signature covers the bytes  "LL1|" + payloadJSON  (domain separation). Payload: {"v":1,"e":email,"t":"pro","i":"YYYY-MM-DD"} */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./ed25519.js'));
  else root.LLLicense = factory(root.LLEd25519);
})(typeof self !== 'undefined' ? self : this, function (Ed25519) {
  'use strict';

  var PREFIX = 'LL-PRO-';
  var DOMAIN = 'LL1|';

  function b64uToBytes(s) {
    if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('bad base64url');
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64u(bytes) {
    var bin = ''; for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /** @returns {Promise<{valid:boolean, reason?:string, email?:string, tier?:string, issued?:string}>} */
  async function verifyLicense(key, publicKeyB64u) {
    function fail(reason) { return { valid: false, reason: reason }; }
    if (typeof key !== 'string') return fail('empty');
    key = key.replace(/\s+/g, '');
    if (!key) return fail('empty');
    if (key.indexOf(PREFIX) !== 0) return fail('format');
    var bytes, pub;
    try { bytes = b64uToBytes(key.slice(PREFIX.length)); } catch (e) { return fail('format'); }
    try { pub = b64uToBytes(publicKeyB64u); } catch (e) { return fail('bad-public-key'); }
    if (bytes.length <= 64) return fail('format');
    var sig = bytes.slice(0, 64), payload = bytes.slice(64);
    var enc = new TextEncoder();
    var dom = enc.encode(DOMAIN), msg = new Uint8Array(dom.length + payload.length);
    msg.set(dom, 0); msg.set(payload, dom.length);
    var ok = await Ed25519.verify(sig, msg, pub);
    if (!ok) return fail('signature');
    var data;
    try { data = JSON.parse(new TextDecoder().decode(payload)); } catch (e) { return fail('payload'); }
    if (!data || data.v !== 1 || data.t !== 'pro' || typeof data.e !== 'string') return fail('payload');
    return { valid: true, email: data.e, tier: data.t, issued: data.i };
  }

  return { verifyLicense: verifyLicense, PREFIX: PREFIX, DOMAIN: DOMAIN, b64uToBytes: b64uToBytes, bytesToB64u: bytesToB64u };
});
