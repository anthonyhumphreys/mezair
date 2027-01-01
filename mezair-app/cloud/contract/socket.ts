// WebSocket frame contract for the live channel.
//
// The socket only accelerates delivery: durable job reads and event cursors
// recover anything missed. Frames carry a versioned type plus a
// correlation/stream id; payloads are schema-bounded. No tokens appear in
// URLs; the device bearer travels in the authorization header.

import { ErrorCode } from './envelope';

export const SOCKET_FRAME_VERSION = 1;
/** Opt in to additive frames so older strict parsers keep their existing live channel. */
export const SOCKET_FEATURES_HEADER = 'X-Mezair-Socket-Features';
export const MACHINE_ROUTES_CHANGED_FEATURE = 'machine.routes-changed/1';

/** Opt-in, replaceable presentation hints. No job IDs or content travel on this channel. */
export const MESH_VIEWS_FEATURE = 'mesh.views-changed/1';
export const MESH_VIEW_AREAS = ['jobs', 'handoffs', 'devices'] as const;
export type MeshViewArea = (typeof MESH_VIEW_AREAS)[number];

export interface MeshViewCursor {
  /** Opaque per-account stream. Discontinuity requires a fresh snapshot. */
  streamId: string;
  revision: number;
  /** A worker lost its transport. Recheck once after its lease can expire. */
  workerDisconnected?: true;
  /** Server lease deadline in ms. Orders coalesced hints and never grants authority. */
  disconnectedLeaseUntil?: number;
}

export interface MeshViewsChangedFrame extends MeshViewCursor {
  type: 'mesh.views-changed';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  areas: MeshViewArea[];
}

export type SocketFrameType =
  | 'hello'
  | 'subscribe'
  | 'unsubscribe'
  | 'sync.invalidate'
  | 'worker.available'
  | 'machine.routes-changed'
  | 'mesh.views-changed'
  | 'job.available'
  | 'activity'
  | 'gap'
  | 'auth.expiring'
  | 'error';

export interface HelloFrame {
  type: 'hello';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  enrollmentId: string;
  workerIncarnation?: string;
  meshViews?: MeshViewCursor;
}

export interface SubscribeFrame {
  type: 'subscribe';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  /** Scope under observation, e.g. an attempt or job id. */
  scope: string;
  afterSequence?: number | null;
}

export interface UnsubscribeFrame {
  type: 'unsubscribe';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  subscriptionId: string;
}

export interface SyncInvalidateFrame {
  type: 'sync.invalidate';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  epoch: string;
  watermark: number;
}

export interface WorkerAvailableFrame {
  type: 'worker.available';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  enrollmentId: string;
  incarnation: string;
}

/** Replaceable discovery hint. Addresses and credentials remain in authenticated discovery. */
export interface MachineRoutesChangedFrame {
  type: 'machine.routes-changed';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  enrollmentId: string;
}

export interface JobAvailableFrame {
  type: 'job.available';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  jobId: string;
}

export interface ActivityPayload {
  kind: 'stdout' | 'stderr' | 'status';
  text: string;
  byteLength: number;
  truncated: boolean;
}

export interface ActivityFrame {
  type: 'activity';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  attemptId: string;
  generation: number;
  streamId: string;
  sequence: number;
  /** Server-assigned per-job journal position for an individual status row. */
  cursor?: number;
  /** Server-only UTF-16 text offsets before each subsequent stdout/stderr chunk.
   * An array of N offsets covers N+1 consecutive stream positions ending at sequence. */
  chunkEnds?: number[];
  payload: ActivityPayload;
}

export interface GapFrame {
  type: 'gap';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  attemptId: string;
  streamId: string;
  fromSequence: number;
  toSequence: number;
}

export interface AuthExpiringFrame {
  type: 'auth.expiring';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  expiresAt: string;
}

export interface SocketErrorFrame {
  type: 'error';
  version: typeof SOCKET_FRAME_VERSION;
  id: string;
  code: ErrorCode;
  message: string;
  retryable: boolean;
}

export type SocketFrame =
  | HelloFrame
  | SubscribeFrame
  | UnsubscribeFrame
  | SyncInvalidateFrame
  | WorkerAvailableFrame
  | MachineRoutesChangedFrame
  | MeshViewsChangedFrame
  | JobAvailableFrame
  | ActivityFrame
  | GapFrame
  | AuthExpiringFrame
  | SocketErrorFrame;
