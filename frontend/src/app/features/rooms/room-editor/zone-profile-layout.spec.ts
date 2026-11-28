import { readFileSync } from 'node:fs';

// jsdom has no layout: the rule is asserted on the style source, the rendering is measured by the e2e journeys
// (e2e/tests/a11y/text-scale.spec.ts "Edit room" at 200 % text on a 360 px phone).
describe('IR-25 zone profile select in the room editor (found by the full e2e run, text200)', () => {
  const css = readFileSync('src/app/features/rooms/room-editor/room-editor.component.less', 'utf8');

  it('drops the indent when the zone row is narrower than 17 rem, so "Generic thermostat" is not broken inside a word', () => {
    expect(css).toMatch(/\.zone\s*\{[^}]*container-type: inline-size/);
    expect(css).toMatch(/\.zone-profile\s*\{[^}]*margin-inline-start: var\(--hw-space-5\)/);
    expect(css).toMatch(/@container \(max-width: 17rem\)\s*\{\s*margin-inline-start: 0;/);
  });
});
