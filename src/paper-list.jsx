import React, { useEffect, useState } from 'react';
import { textOf, byOrder, publicLink, isPubId, copyText } from './util.js';

// 학부모용 발행신문 링크와 신문 목록(편집실 첫 메뉴) 화면.
// App.jsx에서 목록 화면만 분리한 파일이다.

// 학부모용 발행신문 링크(?view=pubId): 무작위 공개 ID만 쓰며 기자실 코드를 노출하지 않는다.
export const parentLink = (pubId) => publicLink(pubId);
// 가정통신문에 붙여넣을 학부모 안내 문구.
export const parentNoticeText = (room, rec) => {
  const link = parentLink(rec?.pubId);
  return `[${rec.name || room.name} 제${rec.issue}호 발행 안내]\n`
    + `학부모님, 우리 반 신문 제${rec.issue}호가 발행됐어요. `
    + `아래 링크를 누르면 코드 입력 없이 신문을 보실 수 있어요.\n${link}\n`
    + '이전 링크는 더 이상 열리지 않으니 새 링크로 다시 들어와 주세요.';
};
// 발행 직후 학부모 링크 복사 패널(발행한 화면에 그대로 띄운다).
export function PublishedLinkBox({ room, record, showToast, onClose }) {
  const link = parentLink(record?.pubId);
  return (
    <div className="published-link-box no-print" role="status">
      <strong>제{record.issue}호 발행 완료</strong>
      <p className="hint">
        학부모용 발행신문 링크예요. 코드 입력 없이 이 호만 열려요.
        이전 링크는 더 이상 열리지 않으니 새 링크로 다시 보내 주세요.
      </p>
      {link ? (
        <>
          <p className="link-box">{link}</p>
          <div className="row wrap">
            <button className="primary"
              onClick={() => copyText(link, `제${record.issue}호 학부모용 링크`, showToast)}>
              학부모용 링크 복사
            </button>
            <button onClick={() => copyText(parentNoticeText(room, record), '가정통신문 안내 문구', showToast)}>
              가정통신문 문구 복사
            </button>
            <button onClick={() => window.open(link, '_blank', 'noopener,noreferrer')}>
              학부모 화면 미리보기
            </button>
            <button onClick={onClose}>닫기</button>
          </div>
        </>
      ) : (
        <div className="row wrap">
          <p className="hint">공개 링크가 아직 만들어지지 않았어요. 신문 목록에서 '공개 링크 만들기'를 눌러 주세요.</p>
          <button onClick={onClose}>닫기</button>
        </div>
      )}
    </div>
  );
}

/* 신문 목록 카드의 1면 썸네일 재료. 승인 기사 중 사진 있는 기사를 대표로,
   없으면 첫 승인 기사를, 발행 중 호는 승인 전 기사라도 대표로 보여 준다. */
export function thumbOfArticles(list) {
  const sorted = [...(Array.isArray(list) ? list : [])].sort(byOrder);
  const approved = sorted.filter((a) => a.status === 'approved');
  const pool = approved.length > 0 ? approved : sorted;
  const lead = pool.find((a) => typeof a.photo === 'string' && a.photo) || pool[0];
  if (!lead) return null;
  return {
    title: textOf(lead.title, '제목 없음'),
    subtitle: textOf(lead.subtitle),
    author: textOf(lead.author, '이름 없음'),
    type: textOf(lead.type, '학급 소식'),
    status: lead.status || '',
    photo: typeof lead.photo === 'string' && lead.photo.startsWith('data:image/')
      ? lead.photo : '',
    excerpt: textOf(lead.body).replace(/\s+/g, ' ').trim().slice(0, 90),
    headlines: pool.filter((a) => a.id !== lead.id)
      .map((a) => textOf(a.title, '제목 없음')).slice(0, 3),
  };
}
const PAPER_LIST_PREFS_KEY = 'cn-paper-list-prefs';
function loadPaperListPrefs() {
  try {
    const v = JSON.parse(localStorage.getItem(PAPER_LIST_PREFS_KEY) || '{}');
    return {
      layout: v.layout === 'list' ? 'list' : 'grid',
      thumb: v.thumb === 'large' ? 'large' : 'small',
    };
  } catch { return { layout: 'grid', thumb: 'small' }; }
}


export default function PaperList({
  room, roomSettings, currentIssue, publishedIssues, issueThumbs,
  currentCounts, approvedCountOf, isPastEdit, visibleIssue, busy,
  countsApproved, lastPublished, showToast, setLastPublished,
  publishNext, openIssueEdit, goPreview, openSettings,
  deletePublishedIssue, setArchive, includeCurrent, setIncludeCurrent,
  republishPublicIssue, togglePublicVisibility, createPublicLink,
}) {
  const [paperPrefs, setPaperPrefs] = useState(loadPaperListPrefs);
  const [paperSearch, setPaperSearch] = useState('');
  const [paperYear, setPaperYear] = useState('');
  // 보기 방식(그리드/목록·썸네일 크기)은 이 브라우저에 기억한다.
  useEffect(() => {
    try { localStorage.setItem(PAPER_LIST_PREFS_KEY, JSON.stringify(paperPrefs)); } catch {}
  }, [paperPrefs]);

  // 발행 중 호를 맨 앞에 크게, 발행 완료 호는 최신순으로.
  const paperCards = [
    { issue: currentIssue, date: room.date || '', current: true },
    ...[...publishedIssues].reverse().map((r) => ({ ...r, current: false })),
  ];
  const paperYears = [...new Set(paperCards
    .map((c) => String(c.date || '').slice(0, 4))
    .filter((y) => /^\d{4}$/.test(y)))].sort().reverse();
  const paperQuery = paperSearch.trim().toLowerCase();
  const shownPaperCards = paperCards.filter((card) => {
    if (paperYear && !String(card.date || '').startsWith(paperYear)) return false;
    if (!paperQuery) return true;
    const thumb = issueThumbs[String(card.issue)];
    const haystack = `제${card.issue}호 ${card.issue} ${card.date || ''} `
      + `${card.current ? '발행 중' : '발행 완료'} ${thumb?.title || ''} `
      + `${(thumb?.headlines || []).join(' ')}`;
    return haystack.toLowerCase().includes(paperQuery);
  });
  const currentApproved = currentCounts?.approved
    ?? (isPastEdit ? 0 : countsApproved);

  return (
<main className="papers-page">
  <section className="card papers-card">
    <div className="papers-head">
      <div>
        <h2>신문 목록</h2>
        <p className="hint">
          {room.name} · 발행 중 제{currentIssue}호
          {publishedIssues.length > 0
            ? ` · 발행 완료 ${publishedIssues.length}개 호` : ' · 아직 발행 완료한 호가 없어요'}
        </p>
      </div>
      <div className="papers-tools">
        <label className="papers-search">찾기
          <input value={paperSearch} placeholder="호수·날짜·기사 제목"
            onChange={(e) => setPaperSearch(e.target.value)} />
        </label>
        {paperYears.length > 1 && (
          <label>연도
            <select value={paperYear} onChange={(e) => setPaperYear(e.target.value)}>
              <option value="">전체</option>
              {paperYears.map((y) => <option key={y} value={y}>{y}년</option>)}
            </select>
          </label>
        )}
        <div className="segmented papers-segmented" role="group" aria-label="목록 보기 방식">
          {[['grid', '그리드'], ['list', '목록']].map(([key, label]) => (
            <button key={key} type="button"
              className={paperPrefs.layout === key ? 'on' : ''}
              aria-pressed={paperPrefs.layout === key}
              onClick={() => setPaperPrefs({ ...paperPrefs, layout: key })}>{label}</button>
          ))}
        </div>
        <div className="segmented papers-segmented" role="group" aria-label="썸네일 크기">
          {[['small', '썸네일 작게'], ['large', '썸네일 크게']].map(([key, label]) => (
            <button key={key} type="button"
              className={paperPrefs.thumb === key ? 'on' : ''}
              aria-pressed={paperPrefs.thumb === key}
              onClick={() => setPaperPrefs({ ...paperPrefs, thumb: key })}>{label}</button>
          ))}
        </div>
      </div>
    </div>

    <div className="papers-publish">
      <button className="primary publish-btn"
        disabled={busy || isPastEdit || currentApproved === 0} onClick={publishNext}>
        제{currentIssue}호 발행하고 다음 호 시작
      </button>
      <p className="hint">
        {isPastEdit
          ? `제${visibleIssue}호(지난호) 편집 중에는 발행할 수 없어요. 기사 탭에서 제${currentIssue}호로 돌아간 뒤 발행해 주세요.`
          : currentApproved === 0
            ? '승인된 기사가 있어야 발행할 수 있어요. 기사 탭에서 승인 도장을 먼저 찍어 주세요.'
            : `승인 기사 ${currentApproved}건이 제${currentIssue}호로 발행돼요. 참여번호와 명단은 그대로 두고 다음 호가 시작돼요.`}
      </p>
      {lastPublished && (
        <PublishedLinkBox room={room} record={lastPublished}
          showToast={showToast} onClose={() => setLastPublished(null)} />
      )}
    </div>

    {shownPaperCards.length === 0 ? (
      <div className="papers-empty">
        <p className="hint">찾는 신문이 없어요. 검색어나 연도를 바꿔 보세요.</p>
        <button onClick={() => { setPaperSearch(''); setPaperYear(''); }}>전체 보기</button>
      </div>
    ) : (
      <div className={`paper-grid layout-${paperPrefs.layout} thumb-${paperPrefs.thumb}`}>
        {shownPaperCards.map((card) => {
          const thumb = issueThumbs[String(card.issue)];
          const editingThis = card.current ? !isPastEdit : visibleIssue === String(card.issue);
          return (
            <article key={`${card.current ? 'current' : 'published'}-${card.issue}`}
              className={`paper-card${card.current ? ' current' : ''}`}
              onClick={() => openIssueEdit(card.issue)}>
              <button type="button" className="paper-thumb-button"
                aria-label={`제${card.issue}호 ${card.current ? '발행 중' : '발행 완료'} 편집 열기`}
                onClick={(e) => { e.stopPropagation(); openIssueEdit(card.issue); }}>
                <span className={`paper-thumb style-${card.sheetStyle || roomSettings.sheetStyle} ${card.colorMode || roomSettings.colorMode}`}>
                  <span className="paper-thumb-meta">
                    <span>제{card.issue}호</span>
                    <span>{card.date || '날짜 없음'}</span>
                  </span>
                  <span className="paper-thumb-name">{card.name || room.name}</span>
                  <span className="paper-thumb-rule" />
                  {thumb ? (
                    <>
                      <span className="paper-thumb-kicker">{thumb.type}</span>
                      <strong className="paper-thumb-title">{thumb.title}</strong>
                      {thumb.subtitle && <span className="paper-thumb-subtitle">{thumb.subtitle}</span>}
                      <span className="paper-thumb-byline">{thumb.author} 기자</span>
                      {thumb.photo
                        ? <img className="paper-thumb-photo" src={thumb.photo} alt="" />
                        : thumb.excerpt && <span className="paper-thumb-excerpt">{thumb.excerpt}</span>}
                      {thumb.headlines.length > 0 && (
                        <span className="paper-thumb-headlines">
                          {thumb.headlines.map((h, i) => <span key={i}>{h}</span>)}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="paper-thumb-empty">
                      {card.current
                        ? '아직 기사가 없어요. 기사가 모이면 1면이 보여요.'
                        : '승인 기사가 없어요.'}
                    </span>
                  )}
                </span>
              </button>
              <div className="paper-card-body">
                <div className="paper-card-head">
                  <strong>제{card.issue}호</strong>
                  <span className={`badge ${card.current ? 'pending' : 'approved'}`}>
                    {card.current ? '발행 중' : '발행 완료'}
                  </span>
                  {!card.current && card.publicHidden && (
                    <span className="badge rejected">공개 중단</span>
                  )}
                  {editingThis && isPastEdit && <span className="hint">편집 중</span>}
                </div>
                <p className="paper-card-meta">
                  {card.date || '날짜 없음'}
                  {card.current
                    ? currentCounts
                      ? ` · 기사 ${currentCounts.total}건 (승인 ${currentCounts.approved} · 검토 중 ${currentCounts.pending})`
                      : ' · 기사 수 세는 중…'
                    : ` · 승인 기사 ${approvedCountOf(card.issue)}건`}
                </p>
                <div className="row wrap paper-card-actions"
                  onClick={(e) => e.stopPropagation()}>
                  <button className="primary" onClick={() => openIssueEdit(card.issue)}>
                    {editingThis && isPastEdit ? '편집 중' : '편집'}
                  </button>
                  {card.current ? (
                    <>
                      <button onClick={() => goPreview()}>지면 미리보기</button>
                      <button onClick={openSettings}>설정</button>
                    </>
                  ) : (
                    <>
                      {isPubId(card.pubId) && !card.publicHidden ? (
                        <>
                          <button onClick={() => window.open(
                            parentLink(card.pubId), '_blank', 'noopener,noreferrer')}>
                            인터넷 신문 보기
                          </button>
                          <button onClick={() => copyText(
                            parentLink(card.pubId),
                            `제${card.issue}호 학부모용 링크`, showToast)}>
                            링크 복사
                          </button>
                          <button disabled={busy} onClick={() => republishPublicIssue(card)}>
                            공개본 다시 만들기
                          </button>
                          <button disabled={busy} onClick={() => togglePublicVisibility(card)}>
                            공개 중단
                          </button>
                        </>
                      ) : isPubId(card.pubId) && card.publicHidden ? (
                        <button className="primary" disabled={busy}
                          onClick={() => togglePublicVisibility(card)}>
                          다시 공개
                        </button>
                      ) : (
                        <button disabled={busy} onClick={() => createPublicLink(card)}>
                          공개 링크 만들기
                        </button>
                      )}
                      <button onClick={() => setArchive(String(card.issue))}>지면 · PDF</button>
                      <button className="danger" disabled={busy}
                        onClick={() => deletePublishedIssue(card)}>
                        삭제
                      </button>
                    </>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    )}

    <div className="papers-all-pdf">
      <label className="check-row">
        <input type="checkbox" checked={includeCurrent}
          onChange={(e) => setIncludeCurrent(e.target.checked)} />
        만드는 중인 제{currentIssue}호도 포함
      </label>
      <button className="big archive-all-btn"
        disabled={publishedIssues.length === 0 && !includeCurrent}
        onClick={() => setArchive('all')}>
        모든 신문 PDF로 보내기
      </button>
      <p className="hint">
        {publishedIssues.length === 0 && !includeCurrent
          ? '아직 발행한 호가 없어요. 만드는 중인 호 포함을 켜거나, 먼저 발행해 주세요.'
          : `발행한 모든 호${includeCurrent ? '와 만드는 중인 호' : ''}를 순서대로, `
            + '호마다 새 쪽으로 한 파일에 저장해요.'}
      </p>
    </div>
  </section>
</main>
  );
}
