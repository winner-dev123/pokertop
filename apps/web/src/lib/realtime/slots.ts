/** Server convention: frames from your own paired phone while you're not seated carry this slot. */
export const SELF_SLOT = 0xffff;

/** True if a frame belongs to the local player (own phone) rather than another seat. */
export function isOwnFrame(slot: number, mySlot: number | null): boolean {
  return slot === SELF_SLOT || (mySlot !== null && slot === mySlot);
}
