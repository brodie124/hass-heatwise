import { test } from '@playwright/test';

/**
 * Wraps a page object method in `test.step`, so each call appears as a named step in reports and
 * traces. `box: true` points failures at the spec line that called the method, not inside it.
 *
 * @example
 * @step()
 * async signInAs(user: Credentials): Promise<DashboardPage> { ... }
 *
 * @step('Filter orders by status')
 * async filterByStatus(status: string): Promise<void> { ... }
 */
export function step(title?: string) {
  return function <This extends object, Args extends unknown[], Return>(
    target: (this: This, ...args: Args) => Promise<Return>,
    context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Promise<Return>>,
  ) {
    return function (this: This, ...args: Args): Promise<Return> {
      const name = title ?? `${this.constructor.name}.${String(context.name)}`;
      return test.step(name, () => target.call(this, ...args), { box: true });
    };
  };
}
