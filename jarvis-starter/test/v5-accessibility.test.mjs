import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { renderedAccessibilityReport } from '../scripts/ui-accessibility.mjs';

const stylesCss = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
const layoutCss = await readFile(new URL('../public/layout.css', import.meta.url), 'utf8');
const hexRgb = hex => `rgb(${hex.replace('#', '').match(/../g).map(part => parseInt(part, 16)).join(', ')})`;
function token(name) {
  const value = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(stylesCss)?.[1];
  assert.ok(value, `missing CSS token --${name}`);
  return hexRgb(value);
}

const style = (changes = {}) => ({
  color: 'rgb(0, 0, 0)',
  backgroundColor: 'rgba(0, 0, 0, 0)',
  backgroundImage: 'none',
  opacity: '1',
  fontSize: '14px',
  fontWeight: '400',
  borderTopColor: 'rgb(0, 0, 0)',
  borderTopWidth: '1px',
  borderTopStyle: 'solid',
  outlineColor: 'rgb(0, 0, 0)',
  outlineWidth: '0px',
  outlineStyle: 'none',
  ...changes,
});

function element(styles, parentElement = null, options = {}) {
  return {
    styles: style(styles),
    parentElement,
    disabled: options.disabled === true,
    placeholder: style({ color: token('text-muted') }),
    getAttribute: name => (name === 'placeholder' ? options.placeholder || null : null),
    getClientRects: () => (options.hidden ? [] : [{}]),
    matches: selector => selector === ':disabled' && options.disabled === true,
  };
}

function report(target, kind = 'text', { focus = false } = {}) {
  const document = {
    activeElement: focus ? target : null,
    querySelector: selector => (selector === '#sample' ? target : null),
    defaultView: { getComputedStyle: (node, pseudo) => (pseudo === '::placeholder' ? node.placeholder : node.styles) },
  };
  return renderedAccessibilityReport([{ name: 'sample', selector: '#sample', kind }], document).checks[0];
}

test('K1 4-view navigation retains all four visible labels on desktop and switches to 4-column bottom bar on mobile', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const desktopNav = html.match(/<nav class="nav-list"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(desktopNav, 'desktop primary navigation is present');
  assert.deepEqual(
    [...desktopNav.matchAll(/<a [^>]*data-view="([^"]+)"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/g)].map(m => [m[1], m[2]]),
    [
      ['home', 'I dag'],
      ['food', 'Mad &amp; Indkøb'],
      ['home-network', 'Hjem &amp; Netværk'],
      ['agents', 'Agenter &amp; Indstillinger'],
    ],
  );
  const mobileNav = html.match(/<nav class="mobile-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(mobileNav, 'mobile 4-column bottom navigation is present');
  assert.equal([...mobileNav.matchAll(/data-view=/g)].length, 4);
  const mobileCss = layoutCss.slice(layoutCss.indexOf('@media (max-width: 767px)'));
  assert.match(mobileCss, /\.mobile-nav\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(mobileCss, /\.sidebar\s*\{\s*display:\s*none;\s*\}/);
});

test('K5 contrast math keeps full precision and detects low-contrast text rather than rounding a pass', () => {
  assert.equal(report(element({ color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' })).textRatio, 21);
  const almost = report(element({ color: 'rgb(119, 119, 119)', backgroundColor: 'rgb(255, 255, 255)' }));
  assert.ok(almost.textRatio < 4.5);
  assert.ok(almost.textRatio > 4.47);
});

test('K5 redesigned styles.css palette tokens exceed WCAG AA contrast targets for text, muted copy, controls, and traffic-light pills', () => {
  const page = element({ backgroundColor: token('bg') });
  const surface = element({ backgroundColor: token('surface') }, page);
  const field = element(
    { color: token('text'), backgroundColor: token('bg'), borderTopColor: token('border-control') },
    surface,
    { placeholder: 'Skriv til JARVIS' },
  );
  const result = report(field, 'field');
  assert.ok(result.textRatio >= 4.5, `field text contrast ${result.textRatio} < 4.5`);
  assert.ok(result.placeholderRatio >= 4.5, `placeholder contrast ${result.placeholderRatio} < 4.5`);
  assert.ok(result.borderRatio >= 3, `control border contrast ${result.borderRatio} < 3.0`);
  assert.equal(result.requiresManualReview, undefined);

  // Muted text on surface & raised surface
  assert.ok(report(element({ color: token('text-muted') }, surface)).textRatio >= 4.5, 'muted text on surface >= 4.5');
  const raised = element({ backgroundColor: token('surface-raised') }, surface);
  assert.ok(report(element({ color: token('text-muted') }, raised)).textRatio >= 4.5, 'muted text on raised surface >= 4.5');

  // Primary accent button text
  assert.ok(report(element({ color: token('accent-text'), backgroundColor: token('accent') })).textRatio >= 4.5, 'primary button contrast >= 4.5');

  // Traffic-light semantic pills
  for (const name of ['green', 'yellow', 'red', 'neutral']) {
    const pillRatio = report(element({ color: token(`status-${name}`), backgroundColor: token(`status-${name}-bg`) })).textRatio;
    assert.ok(pillRatio >= 4.5, `pill-${name} contrast ${pillRatio} < 4.5`);
  }
});

test('K5 shared visible focus ring exceeds 3:1 contrast against adjacent surfaces', () => {
  const focusHex = /--focus-ring:\s*3px solid (#[0-9a-f]{6})/i.exec(stylesCss)?.[1];
  assert.ok(focusHex, 'styles.css defines 3px solid focus ring');
  const field = element(
    {
      color: token('text'),
      backgroundColor: token('bg'),
      outlineColor: hexRgb(focusHex),
      outlineWidth: '3px',
      outlineStyle: 'solid',
    },
    element({ backgroundColor: token('surface') }),
  );
  const focused = report(field, 'focus', { focus: true });
  assert.equal(focused.focused, true);
  assert.equal(focused.outlineWidth, 3);
  assert.equal(focused.outlineStyle, 'solid');
  assert.ok(focused.outlineRatio >= 3, `focus ring contrast ${focused.outlineRatio} < 3.0`);
});

test('K5 computed-style report is standalone for both browser engines and flags unsupported visual evidence', () => {
  const callable = vm.runInNewContext(`(${renderedAccessibilityReport.toString()})`);
  const target = element({ backgroundImage: 'url("synthetic.png")', opacity: '0.7' }, null, { hidden: true, disabled: true });
  const document = {
    querySelector: selector => (selector === '#sample' ? target : null),
    activeElement: null,
    defaultView: { getComputedStyle: node => node.styles },
  };
  const result = callable([{ selector: '#missing' }, { selector: '#sample', kind: 'text' }], document);
  assert.equal(result.checks[0].missing, true);
  assert.equal(result.checks[1].visible, false);
  assert.equal(result.checks[1].disabled, true);
  assert.ok(result.checks[1].requiresManualReview.length > 0);
});

test('K5 gradient endpoints alone cannot establish contrast when foreground lies between their luminance', () => {
  const target = element({ color: 'rgb(119, 119, 119)', backgroundImage: 'linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255))' });
  assert.equal(report(target).textRatio, 1);
});
