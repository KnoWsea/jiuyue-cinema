import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import legacy from '@vitejs/plugin-legacy';

/**
 * 彻底兼容安卓投影仪老旧系统 WebView（Chrome 69–98）：
 * Tailwind CSS v4 产出的多项现代语法在 Chrome < 88 / < 99 上会被整条忽略导致排版挤成一团：
 * 1. @layer（Chrome 99+）
 * 2. :where(...) / :is(...)（Chrome 88+，且含嵌套括号如 :where(>:not(:last-child))）
 * 3. 逻辑属性 padding-inline / padding-block / margin-inline / margin-block / inset（Chrome 87+）
 * 4. @property 驱动的 --tw-space-y-reverse 嵌套 calc()（Chrome 85+）
 * 5. 独立变换属性 translate:（Chrome 104+）
 * 构建后全部安全降级为 Chrome 61+ 标准 CSS。
 */
function downlevelCssForOldWebView(): Plugin {
  function unwrapBalancedBlock(css: string, headerRegex: RegExp): string {
    let out = css;
    let guard = 0;
    while (guard++ < 60) {
      const m = out.match(headerRegex);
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
    return out;
  }

  function unwrapFunctionalPseudo(css: string, pseudo: ':where(' | ':is('): string {
    let out = css;
    let idx = out.indexOf(pseudo);
    while (idx !== -1) {
      let depth = 1;
      let i = idx + pseudo.length;
      while (i < out.length && depth > 0) {
        if (out[i] === '(') depth++;
        else if (out[i] === ')') depth--;
        i++;
      }
      if (depth !== 0) break;
      const inner = out.slice(idx + pseudo.length, i - 1);
      out = out.slice(0, idx) + inner + out.slice(i);
      idx = out.indexOf(pseudo, idx);
    }
    return out;
  }

  function downlevel(css: string): string {
    let out = css;

    // 1. 移除 @layer 声明并解包所有 @layer <name>{...}
    out = out.replace(/@layer\s+[^{;]+;/g, '');
    out = unwrapBalancedBlock(out, /@layer\s+[^{;]+\{/);

    // 2. 解包 Tailwind v4 的 --tw-* 默认变量初始化 @supports 块，确保无 @property 的 Chrome 69-84 也能拿到默认值
    out = unwrapBalancedBlock(out, /@supports\s*\(\(\(-webkit-hyphens:none\)\)[^{]+\{/);

    // 3. 平衡括号解包 :where(...) 和 :is(...)（不留多余右括号，彻底修复 .space-y-* 选择器）
    out = unwrapFunctionalPseudo(out, ':where(');
    out = unwrapFunctionalPseudo(out, ':is(');

    // 4. 静态折叠 calc(var(--spacing) * N) -> (N*0.25)rem，避免老 WebView 嵌套 calc(calc(...)) 失效
    out = out.replace(/calc\(var\(--spacing\)\s*\*\s*(-?(?:\d+\.?\d*|\.\d+))\)/g, (_, numStr: string) => {
      const n = parseFloat(numStr);
      if (!Number.isFinite(n)) return _;
      const rem = Math.round(n * 0.25 * 10000) / 10000;
      return rem === 0 ? '0' : `${rem}rem`;
    });

    // 5. 化简 space-y / space-x 的 reverse 嵌套 calc（项目为标准正序布局）
    out = out.replace(
      /margin-block-start:\s*calc\(([^;{}]+?)\s*\*\s*var\(--tw-space-y-reverse\)\)/g,
      'margin-top:0'
    );
    out = out.replace(
      /margin-block-end:\s*calc\(([^;{}]+?)\s*\*\s*calc\(1\s*-\s*var\(--tw-space-y-reverse\)\)\)/g,
      'margin-bottom:$1'
    );
    out = out.replace(
      /margin-inline-start:\s*calc\(([^;{}]+?)\s*\*\s*var\(--tw-space-x-reverse\)\)/g,
      'margin-left:0'
    );
    out = out.replace(
      /margin-inline-end:\s*calc\(([^;{}]+?)\s*\*\s*calc\(1\s*-\s*var\(--tw-space-x-reverse\)\)\)/g,
      'margin-right:$1'
    );
    // 兜底把未折叠的 var(--spacing) 替换为 0.25rem
    out = out.replace(/var\(--spacing\)/g, '0.25rem');

    // 6. 展开全部 CSS 逻辑属性为物理属性（Chrome 1+ 全兼容）
    out = out.replace(/([;{])\s*padding-inline-start\s*:\s*([^;{}]+)/g, '$1padding-left:$2');
    out = out.replace(/([;{])\s*padding-inline-end\s*:\s*([^;{}]+)/g, '$1padding-right:$2');
    out = out.replace(/([;{])\s*padding-block-start\s*:\s*([^;{}]+)/g, '$1padding-top:$2');
    out = out.replace(/([;{])\s*padding-block-end\s*:\s*([^;{}]+)/g, '$1padding-bottom:$2');
    out = out.replace(/([;{])\s*margin-inline-start\s*:\s*([^;{}]+)/g, '$1margin-left:$2');
    out = out.replace(/([;{])\s*margin-inline-end\s*:\s*([^;{}]+)/g, '$1margin-right:$2');
    out = out.replace(/([;{])\s*margin-block-start\s*:\s*([^;{}]+)/g, '$1margin-top:$2');
    out = out.replace(/([;{])\s*margin-block-end\s*:\s*([^;{}]+)/g, '$1margin-bottom:$2');
    out = out.replace(/([;{])\s*padding-inline\s*:\s*([^;{}]+)/g, '$1padding-left:$2;padding-right:$2');
    out = out.replace(/([;{])\s*padding-block\s*:\s*([^;{}]+)/g, '$1padding-top:$2;padding-bottom:$2');
    out = out.replace(/([;{])\s*margin-inline\s*:\s*([^;{}]+)/g, '$1margin-left:$2;margin-right:$2');
    out = out.replace(/([;{])\s*margin-block\s*:\s*([^;{}]+)/g, '$1margin-top:$2;margin-bottom:$2');
    out = out.replace(/([;{])\s*inset-inline\s*:\s*([^;{}]+)/g, '$1left:$2;right:$2');
    out = out.replace(/([;{])\s*inset-block\s*:\s*([^;{}]+)/g, '$1top:$2;bottom:$2');
    out = out.replace(/([;{])\s*inset\s*:\s*([^;{}]+)/g, '$1top:$2;right:$2;bottom:$2;left:$2');

    // 7. 独立 translate 属性降级为 transform:translate(...)（兼容 Chrome < 104）
    out = out.replace(
      /([;{])\s*translate\s*:\s*var\(--tw-translate-x\)\s+var\(--tw-translate-y\)/g,
      '$1transform:translate(var(--tw-translate-x,0),var(--tw-translate-y,0))'
    );

    return out;
  }

  return {
    name: 'downlevel-css-for-old-webview',
    enforce: 'post',
    generateBundle(_, bundle) {
      for (const asset of Object.values(bundle)) {
        if (asset.type === 'asset' && asset.fileName.endsWith('.css') && typeof asset.source === 'string') {
          asset.source = downlevel(asset.source);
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
    downlevelCssForOldWebView(),
  ],
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2015',
    cssTarget: 'chrome61',
    sourcemap: false,
  },
});
