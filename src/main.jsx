import React from 'react';
import { createRoot } from 'react-dom/client';
import App, { ErrorBoundary } from './App.jsx';
import './index.css';

// App 자체 렌더에서 난 예외(자식 prop 계산 등)도 잡도록 최상위에서 감싼다.
// App 안쪽 경계만으로는 그 바깥에서 평가되는 JSX prop 크래시를 못 잡는다.
createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
