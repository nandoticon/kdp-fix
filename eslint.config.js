import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      'node_modules/**',
      'vendor/**',
      'test-results/**',
      'playwright-report/**',
      'review-shots/**',
      'npm-cache/**'
    ]
  },
  js.configs.recommended,
  {
    files: ['js/**/*.js', 'script.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        zip: 'readonly',
        saveAs: 'readonly',
        lucide: 'readonly'
      }
    }
  },
  {
    files: ['js/**/*.test.js'],
    languageOptions: {
      globals: { ...globals.node }
    }
  },
  {
    files: ['sw.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script',
      globals: { ...globals.serviceworker }
    }
  },
  {
    files: ['scripts/**/*.js', 'scripts/**/*.cjs', 'eslint.config.js', 'playwright.config.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node }
    }
  },
  {
    files: ['scripts/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs'
    }
  },
  {
    files: ['tests/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
        zip: 'readonly'
      }
    }
  }
];
