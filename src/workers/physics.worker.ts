// Physics thread: the XPBD world, shell fracture, fragments and tools run here; the main thread only renders,
// plays audio and handles input. See physics/core.ts for the protocol.
import { PhysicsCore } from '../physics/core';
import type { ToCore } from '../physics/protocol';

const scope = self as unknown as { postMessage(m: unknown, transfer: Transferable[]): void; onmessage: ((e: MessageEvent<ToCore>) => void) | null };
const core = new PhysicsCore((m, transfer) => scope.postMessage(m, transfer));
scope.onmessage = (e) => core.handle(e.data);
