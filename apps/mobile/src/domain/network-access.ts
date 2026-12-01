/**
 * Criterion for network permission.
 *
 * On the GuoXing iPhone, users can turn off "Wireless Data" for a single app. The system only tells us whether cellular data is restricted or not.
 * Both "Close" and "WLAN" are read as `restricted`, so it's just a suspicion. The final decision will depend on whether there is any response to the actual request.
 */
/** `pending`: The system has not yet provided the first reading (within the first few milliseconds of a cold start). This is not a conclusion yet; we will read again later. */
export type WirelessDataState = 'allowed' | 'restricted' | 'unknown' | 'pending';

/** Conclusion of the probe: `reachable` if any response is received (including 4xx/5xx), `no-response` if no response is sent or no feedback is received. */
export type NetworkProbe = 'reachable' | 'no-response';

/**
 * Whether the system's readings are suspicious. `unknown` Also includes: readings taken at the first startup, when the system's confirmation box is still open and no response has been given.
 * At this point, the page that should be behind the query box should be the network permission page, not the login page. Absence of readings (Android, old native) is not considered.
 */
export function wirelessDataSuspect(wirelessData: WirelessDataState | undefined): boolean {
  return wirelessData === 'restricted' || wirelessData === 'unknown';
}

/**
 * Whether to replace the entire screen with a permission page for online access. Only when both "the system does not allow it" and "the request cannot be executed" are true will it be blocked.
 * Those who choose "WLAN" and are connected to WLAN can continue networking; those who only have a temporary disconnection of the network as the system explicitly allows it are also allowed to proceed as usual with network connection prompts.
 */
export function networkAccessBlocked(
  wirelessData: WirelessDataState | undefined,
  probe: NetworkProbe,
): boolean {
  return wirelessDataSuspect(wirelessData) && probe === 'no-response';
}

/**
 * When the system clearly reports "Unknown" (during the first startup, when the inquiry box is still displayed) and there is no response from the detection, first press the button presented: at this time, the request may remain pending.
 * Don't place the login page behind the query box. The reading is not preemptive when it's "restricted": people who choose "WLAN" will pass through here every time they return to the foreground, and if the network is slow, this page will flash.
 */
export const NETWORK_ACCESS_PROVISIONAL_MS = 600;

/** How long until the reading is available (`pending`), and how many times the reading can be taken again. */
export const NETWORK_ACCESS_PENDING_RETRY_MS = 200;
export const NETWORK_ACCESS_PENDING_RETRIES = 10;

/** How often to review when blocking: The user should be released as soon as they return from settings or change their mind in the system prompt. */
export const NETWORK_ACCESS_RECHECK_MS = 2_000;
