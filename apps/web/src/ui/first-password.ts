/** No look-alikes (0/O, 1/l/I), since people read these out or type them from a phone. */
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';

/** A random first password to hand someone, such as `kq7m-x3ht-9wpa-e4rd`. */
export function suggestPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  // Five bits pick one of 32 numbers. The one with no letter is skipped, so every letter is equally likely.
  const picked = [...bytes].map((b) => LETTERS[b & 31]).filter(Boolean);
  return [0, 4, 8, 12].map((i) => picked.slice(i, i + 4).join('')).join('-');
}
