// Which addresses count as "at home": private ranges, link-local, loopback and Tailscale (100.64/10).
// From restock-server (src/server.mjs).

import { BlockList, isIP } from 'node:net';

const HOME = new BlockList();
for (const [net, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]]) HOME.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]]) HOME.addSubnet(net, bits, 'ipv6');

/** Is this a home (or Tailscale) address? Anything that isn't a plain address counts as not. */
export function isHomeAddress(addr) {
  let a = String(addr ?? '').trim().replace(/^"|"$/g, '');
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(a);
  if (bracket) a = bracket[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(a)) a = a.replace(/:\d+$/, '');
  a = a.replace(/%.*$/, '');
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  if (m) a = m[1];
  const v = isIP(a);
  return v === 4 ? HOME.check(a, 'ipv4') : v === 6 ? HOME.check(a, 'ipv6') : false;
}
