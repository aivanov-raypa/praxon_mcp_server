import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**', 'data/**', 'logs/**', 'mock/**', 'admin-ui/node_modules/**', 'admin-ui/dist/**', 'harness.dev.mjs'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'warn',
      'preserve-caught-error': 'off',
    },
  },
  // Admin console page: runs in the browser.
  { files: ['admin-ui/**/*.{js,jsx}'], languageOptions: { globals: { ...globals.browser }, parserOptions: { ecmaFeatures: { jsx: true } } } },
  // Test stubs of streaming models throw on purpose from generators.
  { files: ['test/**'], rules: { 'require-yield': 'off' } },
];
