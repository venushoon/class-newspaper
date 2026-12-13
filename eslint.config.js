import reactHooks from 'eslint-plugin-react-hooks';

// 훅 순서 위반(rules-of-hooks) 같은 실제 오류를 잡는 최소 설정.
// 스타일 규칙은 넣지 않는다.
export default [
  {
    files: ['src/**/*.{js,jsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
];
