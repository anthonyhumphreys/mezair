import { sealedTaskEnvelopeIssue } from '../../contract/sealed';
import { rpcErrorResponse } from './rpc';

// One active source and its fenced worker. No subscriptions, history, event
// journal, replay, durable storage, request body logging or delivery to peers.
export const LIVE_PATH =
  /^\/v1\/cloud-agents\/live\/([a-z0-9-]{1,64})\/([a-z0-9-]{1,64})\/([1-9]\d{0,8})(?:\/(checkout))?$/i;
type Side = 'source' | 'worker';
type Peer = { socket: WebSocket; authorized: () => boolean };
type Room = Partial<Record<Side, Peer>>;

export class AttemptRelay {
  private readonly rooms = new Map<string, Room>();
  connect(id: string, side: Side, authorized: () => boolean): Response {
    if (!authorized()) return rpcErrorResponse(undefined, 'forbidden');
    const room = this.rooms.get(id) ?? {};
    if (!this.rooms.has(id) && this.rooms.size >= 16)
      return rpcErrorResponse(undefined, 'throttled');
    const pair = new WebSocketPair();
    const socket = pair[1];
    socket.accept();
    const other = side === 'source' ? 'worker' : 'source';
    const peer = { socket, authorized };
    const previous = room[side];
    room[side] = peer;
    this.rooms.set(id, room);
    previous?.socket.close(1000, 'replaced');
    let count = 0,
      windowStart = Date.now();
    const close = () => {
      clearInterval(timer);
      if (room[side] !== peer) return;
      delete room[side];
      if (!room[other]) this.rooms.delete(id);
      else
        try {
          room[other].socket.send('detached');
        } catch {
          /* disconnect races */
        }
    };
    const timer = setInterval(() => {
      if (room[side] !== peer || !authorized()) {
        close();
        socket.close(1008, 'expired');
      }
    }, 10000);
    socket.addEventListener('close', close);
    socket.addEventListener('error', close);
    socket.addEventListener('message', ({ data }) => {
      if (Date.now() - windowStart >= 1000) {
        count = 0;
        windowStart = Date.now();
      }
      if (
        room[side] !== peer ||
        typeof data !== 'string' ||
        data.length > 65536 ||
        ++count > 200 ||
        !authorized()
      ) {
        close();
        socket.close(1008, 'invalid');
        return;
      }
      const recipient = room[other];
      if (!recipient) return;
      try {
        if (!recipient.authorized() || sealedTaskEnvelopeIssue(JSON.parse(data)) !== null)
          throw new Error('invalid');
        recipient.socket.send(data);
      } catch {
        close();
        socket.close(1008, 'invalid');
      }
    });
    if (room[other]?.authorized()) {
      // A fresh connection identifier is authenticated as associated data
      // by each endpoint. Old frames cannot be replayed after a reconnect.
      const ready = 'ready:' + crypto.randomUUID();
      room[other].socket.send(ready);
      socket.send(ready);
    }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
}
