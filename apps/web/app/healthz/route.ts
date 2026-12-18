/** Liveness probe for Playwright and container orchestration; served on any host. */
export function GET(): Response {
  return Response.json({ status: 'ok', service: '@tessera/web' });
}
