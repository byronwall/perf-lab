import { defineConfig, type Plugin } from 'vite';
import solid from 'vite-plugin-solid';

/** Puts the script and the style into the HTML, so that the build is one file. */
const oneFile = (): Plugin => ({
  name: 'one-file', enforce: 'post',
  generateBundle(_, bundle) {
    const html = bundle['index.html'];
    if (html?.type !== 'asset') return;
    let text = String(html.source), css = '', js = '';
    for (const [name, x] of Object.entries(bundle)) {
      if (name === 'index.html') continue;
      if (x.type === 'chunk') js += x.code; else if (name.endsWith('.css')) css += x.source;
      delete bundle[name];
    }
    text = text.replace(/<script type="module"[^>]*><\/script>|<link rel="(stylesheet|modulepreload)"[^>]*>/g, '');
    // A function as the replacement: the code holds `$&` and the like.
    text = text.replace('</head>', () => `<style>${css}</style></head>`).replace('</body>', () => `<script type="module">${js.replaceAll('</script', '<\\/script')}</script></body>`);
    html.source = text;
  },
});

export default defineConfig({
  base: './',
  plugins: [solid(), oneFile()],
  // Chrome does not start a module worker in a page that is opened from disk.
  worker: { format: 'iife' },
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: Infinity, cssCodeSplit: false, modulePreload: false, target: 'es2023', rollupOptions: { output: { inlineDynamicImports: true } } },
});
