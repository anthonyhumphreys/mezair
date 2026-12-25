import { emitCompanionEvent } from './companion-events.service.js';
const pickups: {
  id: string;
  threadId: string;
  type: 'handover';
  title: string;
  body: string;
  createdAt: string;
}[] = [];
export function announceThreadPickup(threadId: string) {
  pickups.unshift({
    id: 'pickup:' + threadId,
    threadId,
    type: 'handover',
    title: 'Thread picked up',
    body: 'A shared conversation is ready.',
    createdAt: new Date().toISOString(),
  });
  pickups.splice(20);
  emitCompanionEvent('handover');
}

export function recentPickups() {
  return pickups.slice();
}
