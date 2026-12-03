/**
 * The money layer names chain logos with require('…png'), which Metro turns
 * into image ids. Node can't load a PNG, so a test that reaches those files
 * imports this first: every PNG loads as the number 1.
 */
import Module from 'node:module';

(Module as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> })._extensions['.png'] = (m) => {
  m.exports = 1;
};
