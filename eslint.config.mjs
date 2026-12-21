// Lints React's rules of hooks only; Prettier and tsc cover style and types.
// rules-of-hooks fails CI: a hook after an early return crashes the page as
// soon as that return stops being taken (React errors #300 / #310).
import tsParser from '@typescript-eslint/parser';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
];
