/** JSON response for a mocked `fetch`; a 204 carries no body, as the Fetch spec requires. */
export const reply = (value: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** Deterministic UUID for fixtures: `uid(1)` → `00000000-0000-4000-8000-000000000001`. */
export const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
