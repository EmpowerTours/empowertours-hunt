// Latest-wins guard for async loads. Each call to `next()` starts a new load and
// returns its token; only the newest token is current. A slower, older load that
// finishes last checks `isCurrent` and drops its result instead of overwriting
// the newer one.
export function createLatest() {
  let id = 0;
  return {
    next: (): number => ++id,
    isCurrent: (token: number): boolean => token === id,
  };
}
