import path from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';

const require = createRequire(import.meta.url);
const rnWebPath = path.dirname(require.resolve('react-native-web/package.json'));
const reactPath = path.dirname(require.resolve('react/package.json'));
const reactDomPath = path.dirname(require.resolve('react-dom/package.json'));

export default defineConfig({
  plugins: [
    pluginReact({
      swcReactOptions: {
        importSource: 'react-native-css-interop',
      },
    }),
  ],
  source: {
    entry: {
      index: './index.web.tsx',
    },
    define: {
      __DEV__: JSON.stringify(process.env.NODE_ENV !== 'production'),
      'process.env.EXPO_OS': JSON.stringify('web'),
    },
    include: [
      path.resolve(__dirname, 'src'),
      path.resolve(__dirname, 'App.tsx'),
      path.resolve(__dirname, 'index.web.tsx'),
      path.resolve(__dirname, '../packages/shared'),
      /[\\/]@rn-primitives[\\/]/,
      /[\\/]react-native-css-interop[\\/]/,
      /[\\/]nativewind[\\/]/,
      /[\\/]lucide-react-native[\\/]/,
      /[\\/]@gorhom[\\/]/,
      /[\\/]react-native-reanimated[\\/]/,
      /[\\/]react-native-gesture-handler[\\/]/,
      /[\\/]react-native-safe-area-context[\\/]/,
      /[\\/]react-native-screens[\\/]/,
    ],
  },
  resolve: {
    alias: {
      '~': path.resolve(__dirname, 'src'),
      'react-native$': rnWebPath,
      'react-native': rnWebPath,
      'react-native-web': rnWebPath,
      react: reactPath,
      'react-dom': reactDomPath,
    },
    extensions: [
      '.web.tsx',
      '.web.ts',
      '.web.jsx',
      '.web.js',
      '.tsx',
      '.ts',
      '.jsx',
      '.js',
      '.json',
    ],
  },
  html: {
    template: './index.html',
  },
  output: {
    distPath: {
      root: 'dist/web',
    },
    copy: [{ from: './public', to: '.' }],
  },
  server: {
    port: 5173,
    historyApiFallback: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
