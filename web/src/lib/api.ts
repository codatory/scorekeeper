/**
 * The HTTP surface the app speaks, in one place: a route change lands here
 * once instead of at every fetch site. Same-origin only -- the binary serves
 * the API and the embedded SPA together.
 */
export const CREATE_ROOM_ENDPOINT = '/api/rooms'
export const HEALTH_ENDPOINT = '/api/health'
/** The websocket upgrade path; the room code rides as a query parameter. */
export const WS_ENDPOINT = '/ws'