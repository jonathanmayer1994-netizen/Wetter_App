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
      'data/**',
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
        __ENABLE_WEB_SW__: 'readonly',
        __ENABLE_GITLAB_LEGACY__: 'readonly',
        __APP_VERSION__: 'readonly'
      }
    },
    rules: {
      // Zero-tolerance crash & security rules
      'no-undef': 'error',
      'no-use-before-define': ['error', { functions: false, classes: false, variables: true }],
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-self-assign': 'error',
      'no-constant-condition': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      // Pragmatic ramp-up for legacy monolith debt (tracked & reduced in P3-P5)
      'no-empty': ['warn', { allowEmptyCatch: false }],
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
      'no-useless-escape': 'warn',
      'no-control-regex': 'warn'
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
