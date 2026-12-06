/**
 * Client address. With `trustProxy` hops, the entry of X-Forwarded-For added by the first trusted proxy
 * (the one the client cannot forge: Nginx overwrites the header with `$remote_addr`). Without it, the socket peer.
 * Shared by the WebSocket server and the admin console so both limit and audit the same address.
 */
export function clientIp(req, trustProxy = 0) {
  const peer = req.socket.remoteAddress ?? '?';
  if (!trustProxy) return peer;
  const chain = String(req.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return chain[chain.length - trustProxy] ?? peer;
}
