import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages 배포 주소가 https://<계정>.github.io/class-newspaper/ 라는 전제.
// 저장소 이름을 다르게 만들면 base도 그 이름으로 바꿔야 한다.
export default defineConfig({
  plugins: [react()],
  base: '/class-newspaper/',
});
