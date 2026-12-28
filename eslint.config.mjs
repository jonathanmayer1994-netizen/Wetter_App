import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'dist-web/**',
      'dist-ios/**',
      'vendor/**',
      'tests/e2e/**'
    ]
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.worker,
        L: 'readonly',
        __APP_TARGET__: 'readonly',
        __ENABLE_WEB_SW__: 'readonly'
      }
    },
    rules: {
      'no-use-before-define': ['error', { functions: false, classes: false, variables: true }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }]
    }
  },
  {
    files: ['sw.js', 'background.worker.js'],
    languageOptions: {
      globals: {
        ...globals.serviceworker,
        ...globals.worker
      }
    }
  }
];
