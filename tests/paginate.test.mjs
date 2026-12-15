// 쪽 나눔 회귀 테스트: node --test tests/paginate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  paginateArticles, layoutOf, elementsOf, elementWidthPct, elementCssVars,
} from '../src/lib.js';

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

test('요소 너비는 단 기준이고 widthPct가 덮는다', () => {
  assert.equal(elementWidthPct({ span: 'col1' }, 2), 50);
  assert.equal(elementWidthPct({ span: 'col1' }, 3), 33);
  assert.equal(elementWidthPct({ span: 'col2' }, 3), 67);
  assert.equal(elementWidthPct({ span: 'col2' }, 2), 100);
  assert.equal(elementWidthPct({ span: 'full' }, 3), 100);
  assert.equal(elementWidthPct({ span: 'col1', widthPct: 72 }, 2), 72);
  assert.equal(elementWidthPct({}, 2), 100); // 옛 요소는 전폭 유지
  const [quiz] = elementsOf({ elements: [{
    id: 'q1', type: 'quiz', title: '퀴즈', body: '문제?', page: 1, order: 0,
    choices: '보기 1\n보기 2', answer: '보기 1', span: 'col1', widthPct: 45,
  }] });
  assert.equal(quiz.type, 'quiz');
  assert.equal(quiz.choices, '보기 1\n보기 2');
  assert.equal(quiz.answer, '보기 1');
  assert.equal(quiz.span, 'col1');
  assert.equal(quiz.widthPct, 45);
  assert.equal(quiz.place, 'top'); // 옛 요소는 기사 위 유지
  const [fill] = elementsOf({ elements: [{
    id: 'n1', type: 'notice', title: '알림', body: '내용',
    page: 0, order: 0, span: 'col1', place: 'bottom',
  }] });
  assert.equal(fill.place, 'bottom'); // 빈 구석 요소는 기사 아래
});

test('1단 요소 둘은 나란히 앉아 전폭 둘보다 예산을 덜 쓴다', () => {
  const articles = [article(1, 400), article(2, 400)];
  const el = (id, span) => ({
    id, type: 'notice', title: '알림', body: '내용입니다. '.repeat(6),
    page: 0, order: id === 'e1' ? 0 : 10, span,
  });
  const sideBySide = paginateArticles(articles, 'A3',
    layoutOf({ elements: [el('e1', 'col1'), el('e2', 'col1')] }));
  const stacked = paginateArticles(articles, 'A3',
    layoutOf({ elements: [el('e1', 'full'), el('e2', 'full')] }));
  assert.ok(sideBySide[0].budget > stacked[0].budget,
    `나란히 ${sideBySide[0].budget} vs 쌓임 ${stacked[0].budget}`);
  // 퀴즈 보기·정답도 쪽 나눔 비용에 들어간다.
  const quiz = paginateArticles(articles, 'A3', layoutOf({
    elements: [{
      id: 'q1', type: 'quiz', title: '퀴즈', body: '문제입니다.',
      choices: '보기 1\n보기 2\n보기 3\n보기 4', answer: '보기 2',
      page: 0, order: 0, span: 'col1',
    }],
  }));
  const none = paginateArticles(articles, 'A3', layoutOf({}));
  assert.ok(quiz[0].budget < none[0].budget - 80,
    `퀴즈 예산 ${quiz[0].budget} vs 없음 ${none[0].budget}`);
});

test('요소 색·테두리는 정규화되고 옛 요소는 기본값 유지', () => {
  const [styled, legacy, bad] = elementsOf({ elements: [
    {
      id: 's1', type: 'notice', title: '알림', body: '내용', page: 0, order: 0,
      bgColor: '#EEF6E9', borderColor: '#2e7d4f', textColor: '#17351f',
      borderStyle: 'dashed', radius: 99,
    },
    { id: 's2', type: 'notice', title: '옛 요소', body: '내용', page: 0, order: 10 },
    {
      id: 's3', type: 'divider', title: '', body: '', page: 0, order: 20,
      bgColor: 'red', borderStyle: 'wavy', radius: 'x',
    },
  ] });
  assert.equal(styled.bgColor, '#eef6e9');
  assert.equal(styled.borderStyle, 'dashed');
  assert.equal(styled.radius, 28);
  assert.deepEqual(elementCssVars(styled), {
    '--el-bg': '#eef6e9', '--el-border': '#2e7d4f', '--el-text': '#17351f',
    '--el-border-style': 'dashed', '--el-border-width': '2px',
    '--el-radius': '28px',
  });
  // 옛 요소는 변수가 없어 테마 기본색·모양 그대로다.
  assert.equal(legacy.bgColor, '');
  assert.equal(legacy.borderStyle, '');
  assert.equal(legacy.radius, null);
  assert.deepEqual(elementCssVars(legacy), {});
  // 잘못된 값은 기본값으로 떨어진다.
  assert.equal(bad.bgColor, '');
  assert.equal(bad.borderStyle, '');
  assert.equal(bad.radius, null);
  assert.equal(elementCssVars({ borderStyle: 'none' })['--el-border-width'], '0px');
  assert.equal(elementCssVars({ borderStyle: 'double' })['--el-border-width'], '4px');
});
