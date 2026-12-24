/**
 * Whether an element has a box now. Settings opens over the chats, which stay mounted behind it
 * and hidden (App.tsx): everything in them then measures nothing, and that is no size to remember.
 */
export const laidOut = (element: Element): boolean => element.getClientRects().length > 0;
