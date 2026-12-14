// 쪽 나눔 회귀 테스트: node --test tests/paginate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paginateArticles, layoutOf } from '../src/lib.js';

const article = (i, chars = 300) => ({
  id: `a${i}`, title: `기사 ${i}`, subtitle: '', author: '김기자',
  type: '학급 소식', body: '가'.repeat(chars), photo: '', photoCaption: '',
});

test('편집장의 말이 길면 마지막 면이 넘치지 않게 면이 늘어난다', () => {
  const articles = [article(1, 500), article(2, 500), article(3, 500)];
  const without = paginateArticles(articles, 'A3', layoutOf({}));
  const withNote = paginateArticles(articles, 'A3',
    layoutOf({ editorNote: '편집장의 말입니다. '.repeat(60), editorName: '김선생' }));
  assert.ok(withNote.length >= without.length);
  const last = withNote[withNote.length - 1];
  assert.ok(last.used <= last.budget + 1 || last.editorNoteOnly,
    `마지막 면 사용량 ${last.used} > 예산 ${last.budget}`);
});

test('일정 표는 줄 수만큼 쪽 나눔 비용에 반영된다', () => {
  const articles = [article(1, 400), article(2, 400)];
  const short = paginateArticles(articles, 'A3', layoutOf({
    elements: [{ id: 'e1', type: 'schedule', title: '일정', body: '월 | 행사', page: 0, order: 0 }],
  }));
  const long = paginateArticles(articles, 'A3', layoutOf({
    elements: [{
      id: 'e1', type: 'schedule', title: '일정', page: 0, order: 0,
      body: Array.from({ length: 20 }, (_, i) => `${i + 1}일 | 행사`).join('\n'),
    }],
  }));
  assert.ok(long[0].budget < short[0].budget - 300,
    `긴 일정 표 예산 ${long[0].budget} vs 짧은 일정 표 ${short[0].budget}`);
});
