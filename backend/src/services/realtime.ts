import type { Server } from 'socket.io';

/**
 * Tiny indirection so services can publish real-time events without importing
 * the Socket.IO server (avoids circular imports; no-op when no server is attached,
 * e.g. in unit tests).
 */
let io: Server | null = null;

export const realtime = {
  attach(server: Server) {
    io = server;
  },
  detach() {
    io = null;
  },
  emit(event: string, payload: unknown) {
    io?.emit(event, payload);
  },
  clientCount(): number {
    return io ? io.engine.clientsCount : 0;
  },
};
