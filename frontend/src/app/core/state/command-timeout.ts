import { ApiResult, failure } from '../api/api-error';

// IR-06: a command that gets no result within 10 s is rolled back.
export const COMMAND_TIMEOUT_MS = 10_000;

// Runs `send` and settles with its result, or with `command_timeout` after COMMAND_TIMEOUT_MS. A late result is
// ignored here (the server's state event shows what actually happened); a rejection becomes `unknown_error`.
export function sendWithTimeout<T>(send: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(failure('command_timeout', 'No result within 10 s'));
      }
    }, COMMAND_TIMEOUT_MS);
    send()
      .then(result => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(result);
        }
      })
      .catch(() => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(failure('unknown_error'));
        }
      });
  });
}
