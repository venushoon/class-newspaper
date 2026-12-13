import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages 배포 주소가 https://<계정>.github.io/class-newspaper/ 라는 전제.
// 저장소 이름을 다르게 만들면 base도 그 이름으로 바꿔야 한다.
export default defineConfig({
  plugins: [react()],
  base: '/class-newspaper/',
  build: {
    rollupOptions: {
      output: {
        // firebase는 크고 자주 바뀌지 않으므로 별도 청크로 분리해
        // 앱 코드만 바뀔 때 브라우저 캐시를 그대로 쓰게 한다.
        manualChunks(id) {
          if (id.includes('node_modules/firebase/')
            || id.includes('node_modules/@firebase/')) {
            return 'firebase';
          }
          return undefined;
        },
      },
    },
  },
});
