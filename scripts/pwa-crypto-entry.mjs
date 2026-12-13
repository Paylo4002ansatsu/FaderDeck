import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

export function sign(secret, message) {
  return bytesToHex(hmac(sha256, sha256(utf8ToBytes(secret)), utf8ToBytes(message)));
}
