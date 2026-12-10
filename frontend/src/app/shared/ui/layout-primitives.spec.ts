import { readFileSync } from 'node:fs';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ButtonComponent } from './button/button.component';
import { FieldActionRowComponent } from './field-action-row/field-action-row.component';
import { SelectComponent } from './select/select.component';
import { SheetActionBarComponent } from './sheet-action-bar/sheet-action-bar.component';

@Component({
  imports: [
    ButtonComponent,
    FieldActionRowComponent,
    SelectComponent,
    SheetActionBarComponent,
  ],
  template: `
    <hw-field-action-row>
      <hw-select
        label="Split at"
        hint="Each part must be at least 30 minutes."
        [options]="[]"
      />
      <hw-button
        hwFieldAction
        variant="secondary"
      >
        Split
      </hw-button>
    </hw-field-action-row>

    <hw-sheet-action-bar>
      <hw-button
        hwActionStart
        variant="text"
      >
        Delete
      </hw-button>
      <hw-button variant="secondary">Cancel</hw-button>
      <hw-button>Save</hw-button>
    </hw-sheet-action-bar>

    <hw-sheet-action-bar>
      <hw-button>Close</hw-button>
    </hw-sheet-action-bar>
  `,
})
class HostComponent {}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  return { root: fixture.nativeElement as HTMLElement };
}

const read = (path: string): string => readFileSync(path, 'utf8');

describe('IR-20 / IR-25 hw-field-action-row (issue 5)', () => {
  it('puts the field and the action in the same grid, the action in its own cell outside the field', () => {
    const { root } = setup();
    const row = root.querySelector('hw-field-action-row .row') as HTMLElement;
    expect(row.querySelector('hw-form-field')).not.toBeNull();
    const action = row.querySelector(':scope > .action') as HTMLElement;
    expect(action.querySelector('hw-button[hwFieldAction]')?.textContent?.trim()).toBe('Split');
    expect(row.querySelector('hw-form-field hw-button')).toBeNull();
  });

  it('IR-25 / KIT-BUG-1b: hw-select and hw-text-field are the field themselves: one label, host steps out of the row', () => {
    const { root } = setup();
    expect(root.querySelectorAll('hw-field-action-row label').length).toBe(1);
    for (const name of [
      'select/select',
      'text-field/text-field',
    ]) {
      const css = read(`src/app/shared/ui/${name}.component.less`);
      expect(css).toMatch(/:host\s*\{[^}]*display: var\(--hw-field-host-display, block\)/);
    }
  });

  it('keeps the label, the control box and the hint/error in separate rows of the field', () => {
    const { root } = setup();
    const field = root.querySelector('hw-select hw-form-field .field') as HTMLElement;
    const parts = Array.from(field.children).map(child => child.className);
    expect(parts).toEqual([
      'label',
      'control',
      'foot',
    ]);
    expect(field.querySelector('.control button[role="combobox"]')).not.toBeNull();
    expect(field.querySelector('.foot .hint')).not.toBeNull();
  });

  it('aligns by subgrid (action in the control row) and stacks the action under the field in a narrow container', () => {
    const css = read('src/app/shared/ui/field-action-row/field-action-row.component.less');
    expect(css).toContain('--hw-field-rows: subgrid');
    expect(css).toMatch(/\.action\s*\{[^}]*grid-row: 2/);
    expect(css).toContain('container-type: inline-size');
    expect(css).toMatch(/@container \(max-width: 24rem\)[\s\S]*grid-row: 4/);
    expect(css).toContain('--hw-button-width: 100%');
  });

  it('gives the row the same row gap as the field, so the action lines up with the control box (KIT-BUG-1)', () => {
    const css = read('src/app/shared/ui/field-action-row/field-action-row.component.less');
    expect(css).toMatch(/\.row\s*\{[^}]*row-gap: var\(--hw-space-1\)/);
    expect(css).not.toMatch(/\.row\s*\{[^}]*row-gap: 0/);
  });

  it('does not use a one-off offset or bottom alignment for the action', () => {
    const css = read('src/app/shared/ui/field-action-row/field-action-row.component.less');
    expect(css).not.toMatch(/align-items:\s*(flex-)?end/);
    expect(css).not.toMatch(/margin-(block-)?(top|start):\s*calc/);
  });
});

describe('IR-20 / IR-25 hw-sheet-action-bar', () => {
  it('projects the start action separately from the end group, in DOM order Cancel then Save', () => {
    const { root } = setup();
    const bar = root.querySelector('hw-sheet-action-bar') as HTMLElement;
    expect(Array.from(bar.querySelectorAll('.start hw-button')).map(b => b.textContent?.trim())).toEqual([
      'Delete',
    ]);
    expect(Array.from(bar.querySelectorAll('.end hw-button')).map(b => b.textContent?.trim())).toEqual([
      'Cancel',
      'Save',
    ]);
    expect(bar.querySelector('.bar')?.getAttribute('role')).toBe('group');
  });

  it('leaves the start slot empty (and so hidden, no gap) when no start action is given', () => {
    const { root } = setup();
    const second = root.querySelectorAll('hw-sheet-action-bar')[1] as HTMLElement;
    expect(second.querySelector('.start')?.childElementCount).toBe(0);
    expect(read('src/app/shared/ui/sheet-action-bar/sheet-action-bar.component.less')).toContain('.start:empty');
  });

  it('gives every button the same minimum width and stacks them full width with the primary on top at 26rem', () => {
    const css = read('src/app/shared/ui/sheet-action-bar/sheet-action-bar.component.less');
    expect(css).toContain('--hw-button-min-width: 7rem');
    expect(css).toMatch(/@container \(max-width: 26rem\)[\s\S]*column-reverse[\s\S]*--hw-button-width: 100%/);
  });

  it('keeps buttons at the 44 px minimum height (IR-20)', () => {
    expect(read('src/app/shared/ui/button/button.component.less')).toContain('min-height: var(--hw-tap)');
  });
});

describe('IR-25 mobile layout primitives and kit overflow guards', () => {
  const layout = read('src/styles/_layout.less');
  const tokens = read('src/styles/_tokens.less');

  it('defines a 16 px phone gutter and a page, stack and cluster primitive', () => {
    expect(tokens).toContain('--hw-gutter: var(--hw-space-4)');
    expect(tokens).toMatch(/--hw-space-4:\s*1rem/);
    for (const name of [
      '.hw-screen',
      '.hw-page',
      '.hw-stack',
      '.hw-cluster',
      '.hw-user-text',
      '.hw-scroll-x',
    ])
      expect(layout).toContain(name);

    // A page body is a screen with more vertical room: both pad by exactly the gutter, so their widths match.
    expect(layout).toMatch(/\.hw-screen\s*\{[^}]*padding-inline: var\(--hw-gutter\)/);
    expect(layout).toMatch(/\.hw-page\s*\{[^}]*\.hw-screen\(\);/);
  });

  it('does not hide overflow bugs with a global overflow-x: hidden', () => {
    expect(layout).not.toMatch(/overflow-x:\s*hidden/);
    expect(read('src/styles/_base.less')).not.toMatch(/overflow-x:\s*hidden/);
  });

  it('lets the banner text shrink instead of forcing 10rem', () => {
    const css = read('src/app/shared/ui/banner/banner.component.less');
    expect(css).not.toMatch(/min-width:\s*10rem/);
    expect(css).toMatch(/\.content\s*\{[^}]*min-width: 0/);
  });

  it.each([
    'segmented-control/segmented-control.component.less',
    'page-header/page-header.component.less',
    'list-row/list-row.component.less',
    'chip/chip.component.less',
    'stepper/stepper.component.less',
    'form-field/form-field.component.less',
  ])('wraps long text instead of overflowing in %s', file => {
    const css = read(`src/app/shared/ui/${file}`);
    expect(css).toContain('min-width: 0');
    // The segmented control breaks between words, not inside them (p8: home-room KIT-BUG-02); the rest may break anywhere.
    expect(css).toMatch(/overflow-wrap: (anywhere|break-word)/);
  });
});
