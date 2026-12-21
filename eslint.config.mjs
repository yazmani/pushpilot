// React's rules, from eslint-plugin-react-hooks' recommended preset: the rules
// of hooks plus the React Compiler checks (pure renders, no state set
// synchronously in effects, no mutation of props or state, refs not read
// during render). Prettier and tsc cover style and types.
import tsParser from '@typescript-eslint/parser';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser },
    ...reactHooks.configs.flat.recommended,
  },
];
