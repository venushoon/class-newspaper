// 쪽 나눔 회귀 테스트: node --test tests/paginate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  paginateArticles, layoutOf, elementsOf, elementWidthPct, elementCssVars,
  pageLayoutsOf, applyTemplateToLayouts, templateOf, nextOpenIssue,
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

test('템플릿은 고른 면에만 적용되고 다른 면은 그대로다', () => {
  const current = pageLayoutsOf({ templateFirst: 'classic', templateRest: 'classic' });
  const next = applyTemplateToLayouts(current, 0, templateOf('kids'));
  assert.equal(next[0].template, 'kids');
  assert.equal(next[1].template, 'classic');
  const lay = layoutOf({ pageLayouts: next });
  assert.deepEqual([0, 1, 2, 3].map((i) => lay.sideFor(i).template.id),
    ['kids', 'classic', 'classic', 'classic']);
  // 2면에 적용해도 1면은 그대로, 3면부터는 2면(마지막 저장 면)을 따른다.
  const next2 = applyTemplateToLayouts(next, 1, templateOf('photo-album'));
  const lay2 = layoutOf({ pageLayouts: next2 });
  assert.deepEqual([0, 1, 2, 3].map((i) => lay2.sideFor(i).template.id),
    ['kids', 'photo-album', 'photo-album', 'photo-album']);
  // 배열보다 뒤 면을 고르면 중간 면은 마지막 면 설정을 잇는다.
  const next3 = applyTemplateToLayouts(next, 2, templateOf('briefs'));
  assert.deepEqual(next3.map((e) => e.template), ['kids', 'classic', 'briefs']);
});

test('면별 배열이 1개만 저장돼 있어도 1면 템플릿이 전 면에 새지 않는다', () => {
  // 옛 데이터: pageLayouts 1개 + 파생 필드. 2면부터는 파생 필드로 복원된다.
  const restored = pageLayoutsOf({
    pageLayouts: [{ template: 'kids', density: 'roomy', columns: 2 }],
    templateFirst: 'kids', templateRest: 'classic',
    densityRest: 'normal', columnsRest: 2,
  });
  assert.deepEqual(restored.map((e) => e.template), ['kids', 'classic']);
  // 파생 필드가 없으면 2면부터는 기본값으로 채워진다.
  const padded = pageLayoutsOf({
    pageLayouts: [{ template: 'kids', density: 'roomy', columns: 2 }],
  });
  assert.deepEqual(padded.map((e) => e.template), ['kids', 'classic']);
  // 1개짜리 배열에 직접 1면 템플릿을 바꿔도 2면부터는 옛 템플릿을 지킨다.
  const next = applyTemplateToLayouts(
    [{ template: 'kids', density: 'roomy', columns: 2 }], 0, templateOf('modern'));
  const lay = layoutOf({ pageLayouts: next });
  assert.deepEqual([0, 1, 2].map((i) => lay.sideFor(i).template.id),
    ['modern', 'kids', 'kids']);
});

test('A4 기본 레이아웃은 3단 뉴스이고 저장된 설정은 존중한다', () => {
  // 저장된 레이아웃이 없는 A4 기자실은 3단으로 시작한다.
  assert.deepEqual(pageLayoutsOf({ size: 'A4' }).map((e) => [e.template, e.columns]),
    [['news3', 3], ['news3', 3]]);
  // 저장된 템플릿이 있으면 기본값으로 덮지 않는다.
  assert.deepEqual(
    pageLayoutsOf({ size: 'A4', templateFirst: 'classic', templateRest: 'classic' })
      .map((e) => [e.template, e.columns]),
    [['classic', 2], ['classic', 2]]);
  // A3 벽신문 기본은 기존 정통 신문 2단 유지.
  assert.deepEqual(pageLayoutsOf({ size: 'A3' }).map((e) => [e.template, e.columns]),
    [['classic', 2], ['classic', 2]]);
});

test('A4 밀도 조정으로 300자 기사 12개가 3면에 들어가고 밀도 순서가 맞다', () => {
  const articles = Array.from({ length: 12 }, (_, i) => article(i + 1, 300));
  const pagesOf = (density, columns = 3) => paginateArticles(articles, 'A4',
    layoutOf({
      pageLayouts: [
        { template: 'news3', density, columns },
        { template: 'news3', density, columns },
      ],
    })).length;
  assert.ok(pagesOf('normal') <= 3, `A4 보통 ${pagesOf('normal')}면`);
  assert.ok(pagesOf('compact') <= pagesOf('normal'));
  assert.ok(pagesOf('normal') <= pagesOf('roomy'));
  // 단이 좁아지면 줄 수가 늘어나는 몫이 비용에 반영된다:
  // 3단이 2단보다 비현실적으로 적게 나오지 않는다.
  assert.ok(pagesOf('normal', 3) >= pagesOf('normal', 2) - 1);
  // A3 벽신문 보통 밀도는 기존처럼 300자 12개가 3면 안팎이다.
  const a3 = paginateArticles(articles, 'A3', layoutOf({ size: 'A3' }));
  assert.ok(a3.length <= 3, `A3 보통 ${a3.length}면`);
});

test('발행 뒤 다음 호수는 이미 발행한 호수를 건너뛴다', () => {
  assert.equal(nextOpenIssue('3', []), '4');
  assert.equal(nextOpenIssue('4', [{ issue: '5' }]), '6');
  assert.equal(nextOpenIssue('4', [{ issue: 5 }, { issue: '6' }, { issue: '2' }]), '7');
  assert.equal(nextOpenIssue('998', [{ issue: '999' }]), null);
});
