function decipher(hex) {
  if (hex.length < 12 || hex.length % 2 || hex.length > 32768 || !/^[0-9a-f]+$/i.test(hex))
    return '';
  const bytes = hex.match(/../g).map((v) => parseInt(v, 16)),
    algorithm = bytes[0];
  if (algorithm < 1 || algorithm > 7) return '';
  let state = bytes[1] | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24);
  function next() {
    let value;
    switch (algorithm) {
      case 1:
        state = (Math.imul(state, 1664525) + 1013904223) | 0;
        return state;
      case 2:
        value = state ^ (state << 13);
        value ^= value >>> 17;
        return (state = value ^ (value << 5));
      case 3:
        value = state = (state + 0x9e3779b9) | 0;
        value ^= value >>> 16;
        value = Math.imul(value, 0x85ebca77);
        value ^= value >>> 13;
        value = Math.imul(value, 0xc2b2ae3d);
        return value ^ (value >>> 16);
      case 4:
        value = state = (state + 0x6d2b79f5) | 0;
        value = (value << 7) | (value >>> 25);
        value = (value + 0x9e3779b9) | 0;
        value ^= value >>> 11;
        return Math.imul(value, 0x27d4eb2d);
      case 5:
        value = state ^ (state << 7);
        value ^= value >>> 9;
        value ^= value << 8;
        return (state = (value + 0xa5a5a5a5) | 0);
      case 6:
        state = (Math.imul(state, 0x2c9277b5) + 0xac564b05) | 0;
        value = state ^ (state >>> 18);
        return value >>> ((state >>> 27) & 31);
      case 7:
        value = state = (state + 0x9e3779b9) | 0;
        value ^= value << 5;
        value = Math.imul(value, 0x7feb352d);
        value ^= value >>> 15;
        return Math.imul(value, 0x846ca68b);
    }
  }
  return bytes
    .slice(5)
    .map((byte) => String.fromCharCode(byte ^ (next() & 255)))
    .join('');
}
export function decipherUrl(value) {
  value = String(value ?? '').trim();
  if (/^[0-9a-f]{12,}$/i.test(value)) return decipher(value);
  if (/^[A-Za-z0-9_-]+$/.test(value)) return decodeEnvelope(value);
  try {
    const uri = new URL(value),
      match = /^\/([0-9a-f]{12,})([/,].+)$/i.exec(uri.pathname);
    if (!match) return value;
    const decoded = decipher(match[1]);
    if (decoded) uri.pathname = '/' + decoded + match[2];
    return uri.href;
  } catch {
    return value;
  }
}

const alphabet = 'mK5kEwoGMevnTQcqLdYz-jt394J6xy_10hSIPAROBW8lCUrZiHVDp2gNufsbX7aF';
const envelopeKey = 1237489019;
const algorithms = [4, 5, 1, 0, 2, 3];
const rotate = (value, bits) => (value << bits) | (value >>> (32 - bits));

function step(algorithm, state) {
  const multiply = Math.imul;
  switch (algorithm) {
    case 0: {
      state = (state + 0x8164d35d) >>> 0;
      const mixed = multiply(state ^ (state >>> 15), 0x37c82373);
      const value = multiply(mixed ^ (mixed >>> 13), 0xa4955d1);
      return [state, value ^ (value >>> 16)];
    }
    case 1:
      state = (multiply(state, 0xc2569a5d) + 0x299b133) >>> 0;
      return [state, (state ^ (state >>> 17)) >>> ((state >>> 28) + 8)];
    case 2: {
      state = (state + 0x697d0bb7) >>> 0;
      const mixed = state ^ (state << 7);
      return [state, multiply(mixed ^ (mixed >>> 11), 0xfb43a483) >>> 19];
    }
    case 3: {
      state = (state + 0xe5939839) >>> 0;
      const mixed = ((rotate(state, 11) ^ state) + 0x2965c351) >>> 0;
      return [state, multiply(mixed ^ (mixed >>> 12), 0x228ce65) >>> 21];
    }
    case 4:
      state = (multiply(state, 0xaadad1e9) + 0xec5e86a1) >>> 0;
      return [state, rotate(state ^ (state >>> 13), 32 - (state >>> 27))];
    default: {
      state = (state + 0xa645b893) >>> 0;
      const mixed = multiply(state, 0x6a077c9d);
      const value = multiply(mixed ^ (mixed >>> 16), 0xd6ea4269);
      return [state, (value ^ (value >>> 12) ^ (state >>> 7)) >>> 8];
    }
  }
}

// The public player's current URL format has a seed trailer and a checksum.
export function decodeEnvelope(value) {
  if (
    typeof value !== 'string' ||
    value.length < 8 ||
    value.length > 32768 ||
    value.length % 4 === 1
  )
    return '';
  const bytes = [];
  let accumulator = 0,
    bits = 0;
  for (const char of value) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return '';
    accumulator = (accumulator << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >>> bits) & 255);
    }
  }
  const end = bytes.length - 4;
  if (end < 2) return '';
  const seed =
    ((bytes[end] | (bytes[end + 1] << 8) | (bytes[end + 2] << 16) | (bytes[end + 3] << 24)) ^
      envelopeKey) >>>
    0;
  const algorithm = algorithms[(Math.imul(seed, 0xe8980ba3) >>> 16) % algorithms.length];
  let state = (seed + envelopeKey) >>> 0,
    checksum = envelopeKey;
  const plaintext = [];
  for (let i = 0; i < end; i++) {
    const [next, mask] = step(algorithm, state);
    state = next;
    const byte = bytes[i] ^ (mask & 255);
    if (i === end - 1) return checksum >>> 24 === byte ? String.fromCharCode(...plaintext) : '';
    if (byte < 32 || byte > 126) return '';
    checksum = Math.imul(checksum ^ byte, 0x7b18fb91);
    plaintext.push(byte);
  }
  return '';
}
