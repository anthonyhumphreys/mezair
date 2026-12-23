import { requireOptionalNativeModule } from 'expo';
import {
  MESH_MACHINE_MAX_FRAME_BYTES,
  MESH_MACHINE_SOCKET_SUBPROTOCOL,
} from '../../cloud/contract/machine';
import type { MeshSocket } from './mesh-socket';

interface NativeSocket {
  receive(): Promise<string>;
  send(text: string): Promise<void>;
  close(): void;
}

// React Native's iOS socket adds a browser Origin to the upgrade. Native
// enrollments must use the same origin-free transport as their bootstrap.
export function openMeshSocket(url: string): MeshSocket {
  const native = requireOptionalNativeModule<{
    Socket: { open(url: string, protocol: string, maxBytes: number): NativeSocket };
  }>('MezairMeshSocket');
  if (!native) throw new Error('companion-update-required');
  const socket = native.Socket.open(
    url,
    MESH_MACHINE_SOCKET_SUBPROTOCOL,
    MESH_MACHINE_MAX_FRAME_BYTES,
  );
  let closed = false;
  return {
    listen(message, terminate) {
      const read = async () => {
        while (!closed) {
          const text = await socket.receive();
          if (!closed) message(text);
        }
      };
      void read().catch(() => {
        if (!closed) terminate('machine-socket-error');
      });
    },
    send: (text) => socket.send(text),
    close() {
      if (closed) return;
      closed = true;
      socket.close();
    },
  };
}
