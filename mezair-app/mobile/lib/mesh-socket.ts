import { MESH_MACHINE_SOCKET_SUBPROTOCOL } from '../../cloud/contract/machine';

export interface MeshSocket {
  listen(
    message: (data: unknown) => void,
    terminate: (reason: 'machine-socket-error' | 'machine-session-closed') => void,
  ): void;
  send(text: string): void | Promise<void>;
  close(): void;
}

export function openMeshSocket(url: string): MeshSocket {
  const socket = new WebSocket(url, MESH_MACHINE_SOCKET_SUBPROTOCOL);
  return {
    listen(message, terminate) {
      socket.addEventListener('message', (event) => message(event.data));
      socket.addEventListener('error', () => terminate('machine-socket-error'));
      socket.addEventListener('close', () => terminate('machine-session-closed'));
    },
    send: (text) => socket.send(text),
    close: () => socket.close(1000, 'client-close'),
  };
}
