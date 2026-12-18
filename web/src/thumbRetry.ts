/** One budget per source. Reconnection or a manual retry starts a fresh budget. */
export function thumbnailRetry(reload: () => void, exhausted: () => void) {
  const delays = [600, 1500, 3500];
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    attempt = 0;
  }
  function failed(status?: number) {
    if (timer !== undefined) return;
    if (status === 404 || status === 410 || attempt >= delays.length) return exhausted();
    timer = setTimeout(() => {
      timer = undefined;
      reload();
    }, delays[attempt++]);
  }
  return { failed, reset };
}
