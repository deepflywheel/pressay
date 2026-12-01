// Specification port derivation
export {
  PORT_SLOT_ADMIN,
  PORT_SLOT_API,
  PORT_SLOT_DATABASE,
  PORT_SLOT_DESKTOP,
  PORT_SLOT_DEVTOOLS,
  PORT_SLOT_EXTENSION,
  PORT_SLOT_MOBILE,
  PORT_SLOT_WEB,
  canonicalPort,
  companyPort,
} from './canonical.js';
export type { PortSlot } from './canonical.js';

// Development Port Resolution and Query
export { lookupDevPort, resolveDevPort } from './dev.js';
export type { DevPortOptions } from './dev.js';
