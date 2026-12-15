import reactHooks from 'eslint-plugin-react-hooks';

// 훅 순서 위반(rules-of-hooks)과 미정의 변수(no-undef) 같은 실제 오류를
// 잡는 최소 설정. 스타일 규칙은 넣지 않는다.
// no-undef가 브라우저 전역(window·document 등)을 오류로 보지 않게
// globals를 함께 둔다. printMode 미정의로 지난 호 화면이 죽던 사고
// (lint·build를 모두 통과했음)를 다시 막기 위한 것이다.
const browserGlobals = Object.fromEntries([
  'window', 'document', 'navigator', 'location', 'history', 'screen',
  'localStorage', 'sessionStorage', 'console', 'fetch', 'XMLHttpRequest',
  'URL', 'URLSearchParams', 'Blob', 'File', 'FileReader', 'FormData',
  'Headers', 'Request', 'Response', 'AbortController', 'Image',
  'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'KeyboardEvent',
  'MouseEvent', 'PointerEvent', 'TouchEvent', 'DOMParser', 'XMLSerializer',
  'TextEncoder', 'TextDecoder', 'atob', 'btoa', 'crypto', 'performance',
  'alert', 'confirm', 'prompt', 'open', 'close', 'print', 'postMessage',
  'addEventListener', 'removeEventListener', 'dispatchEvent',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'requestAnimationFrame', 'cancelAnimationFrame', 'queueMicrotask',
  'getComputedStyle', 'matchMedia', 'ResizeObserver', 'IntersectionObserver',
  'MutationObserver', 'structuredClone', 'innerWidth', 'innerHeight',
  'devicePixelRatio', 'scrollTo', 'scrollBy', 'getSelection', 'customElements',
  'indexedDB', 'caches', 'Worker', 'SharedWorker', 'WebSocket', 'EventSource',
  'Notification', 'CSS', 'createImageBitmap', 'OffscreenCanvas', 'visualViewport', 'speechSynthesis',
].map((name) => [name, 'readonly']));

export default [
  {
    files: ['src/**/*.{js,jsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: browserGlobals,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-undef': 'error',
    },
  },
];
