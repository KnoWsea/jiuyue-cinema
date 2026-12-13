import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import legacy from '@vitejs/plugin-legacy';

/**
 * 兼容安卓投影仪旧版系统 WebView（Chrome 69–98）：
 * Tailwind v4 把样式包在 @layer theme/base/components/utilities 中，
 * Chrome < 99 不认识 @layer 会整块忽略。构建后安全解包 @layer 块并保留原顺序。
 */
function unwrapCssLayersPlugin(): Plugin {
  function unwrap(css: string): string {
    // 1. 移除声明语句 @layer theme,base,components,utilities;
    let out = css.replace(/@layer\s+[^{;]+;/g, '');
    // 2. 逐个解包 @layer <name>{...}
    let guard = 0;
    while (guard++ < 30) {
      const m = out.match(/@layer\s+[^{;]+\{/);
      if (!m || m.index === undefined) break;
      const start = m.index;
      const bodyStart = start + m[0].length;
      let depth = 1;
      let i = bodyStart;
      while (i < out.length && depth > 0) {
        if (out[i] === '{') depth++;
        else if (out[i] === '}') depth--;
        i++;
      }
      if (depth !== 0) break;
      const inner = out.slice(bodyStart, i - 1);
      out = out.slice(0, start) + inner + out.slice(i);
    }
    // 3. 把 :where(...) 降级为普通括号去掉 :where（兼容 Chrome < 88）
    out = out.replace(/:where\(([^()]+)\)/g, '$1');
    return out;
  }

  return {
    name: 'unwrap-css-layers-for-old-webview',
    enforce: 'post',
    generateBundle(_, bundle) {
      for (const asset of Object.values(bundle)) {
        if (asset.type === 'asset' && asset.fileName.endsWith('.css') && typeof asset.source === 'string') {
          asset.source = unwrap(asset.source);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    legacy({
      targets: ['chrome >= 58', 'android >= 7'],
      modernPolyfills: true,
    }),
    unwrapCssLayersPlugin(),
  ],
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2015',
    cssTarget: 'chrome61',
    sourcemap: false,
  },
});
