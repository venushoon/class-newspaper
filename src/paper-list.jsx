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
/* QR 크게 보기 창: 학생 참여·학부모 링크가 함께 쓴다.
   평소 화면에는 QR을 깔지 않고, 교실 화면에 띄울 때만 크게 연다. */
export function QrModal({ title, big, note, link, onClose }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let alive = true;
    import('qrcode')
      .then((m) => m.default.toDataURL(link, { width: 720, margin: 2 }))
      .then((u) => { if (alive) setUrl(u); })
      .catch(() => { if (alive) setUrl(''); });
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { alive = false; window.removeEventListener('keydown', onKey); };
  }, [link, onClose]);
  return (
    <div className="qr-modal-backdrop no-print" role="presentation" onClick={onClose}>
      <div className="qr-modal" role="dialog" aria-modal="true" aria-label={title}
        onClick={(e) => e.stopPropagation()}>
        <div className="qr-modal-head">
          <strong>{title}</strong>
          <button type="button" className="qr-modal-close" autoFocus onClick={onClose}>닫기</button>
        </div>
        {url
          ? <img className="qr-modal-img" src={url} alt={`${title} QR 코드`} />
          : <p className="hint">QR 코드를 만드는 중이에요…</p>}
        {big && <p className="qr-modal-big">{big}</p>}
        {note && <p className="qr-modal-note">{note}</p>}
      </div>
    </div>
  );
}

/* 링크 표시는 인코딩을 풀어 짧게 보여 준다(복사는 원래 링크 그대로). */
export function displayLink(link) {
  try { return decodeURIComponent(link); } catch { return link; }
}

// 발행 직후 학부모 링크 복사 패널(발행한 화면에 그대로 띄운다).
export function PublishedLinkBox({ room, record, showToast, onClose }) {
  const [qrOpen, setQrOpen] = useState(false);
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
          <p className="invite-link" title={link}>
            <span className="invite-link-label">학부모 링크</span>
            <span className="invite-link-text">{displayLink(link)}</span>
            <span className="hint">조회수 {Number(record.views) || 0}회</span>
          </p>
          <div className="row wrap published-link-actions">
            <button className="primary"
              onClick={() => copyText(link, `제${record.issue}호 학부모용 링크`, showToast)}>
              링크 복사
            </button>
            <button onClick={() => copyText(parentNoticeText(room, record), '가정통신문 안내 문구', showToast)}>
              가정통신문 문구 복사
            </button>
            <button onClick={() => window.open(link, '_blank', 'noopener,noreferrer')}>보기</button>
            <button onClick={() => setQrOpen(true)}>QR 크게 보기</button>
            <button onClick={onClose}>닫기</button>
          </div>
          {qrOpen && (
            <QrModal title={`제${record.issue}호 학부모용 QR`}
              big={`${room.name} 제${record.issue}호`}
              note="QR을 찍으면 발행신문이 바로 열려요." link={link}
              onClose={() => setQrOpen(false)} />
          )}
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
    return { layout: v.layout === 'grid' ? 'grid' : 'list' };
  } catch { return { layout: 'list' }; }
}


export default function PaperList({
  room, roomSettings, currentIssue, publishedIssues, publicViews = {}, issueThumbs,
  currentCounts, approvedCountOf, isPastEdit, visibleIssue, busy,
  showToast, openIssueEdit, goPreview,
  deletePublishedIssue, setArchive, includeCurrent, setIncludeCurrent,
  republishPublicIssue, togglePublicVisibility, createPublicLink, duplicatePastIssue,
}) {
  const [paperPrefs, setPaperPrefs] = useState(loadPaperListPrefs);
  const [paperSearch, setPaperSearch] = useState('');
  const [paperYear, setPaperYear] = useState('');
  const [qrModal, setQrModal] = useState(null);
  // 보기 방식(목록 기본/그리드)은 이 브라우저에 기억한다. 그리드 썸네일은 작게 고정.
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
          {[['list', '목록'], ['grid', '그리드']].map(([key, label]) => (
            <button key={key} type="button"
              className={paperPrefs.layout === key ? 'on' : ''}
              aria-pressed={paperPrefs.layout === key}
              onClick={() => setPaperPrefs({ ...paperPrefs, layout: key })}>{label}</button>
          ))}
        </div>
      </div>
    </div>


    {shownPaperCards.length === 0 ? (
      <div className="papers-empty">
        <p className="hint">찾는 신문이 없어요. 검색어나 연도를 바꿔 보세요.</p>
        <button onClick={() => { setPaperSearch(''); setPaperYear(''); }}>전체 보기</button>
      </div>
    ) : (
      <div className={`paper-grid layout-${paperPrefs.layout}`}>
        {shownPaperCards.map((card) => {
          const thumb = issueThumbs[String(card.issue)];
          const editingThis = card.current ? !isPastEdit : visibleIssue === String(card.issue);
          return (
            <article key={`${card.current ? 'current' : 'published'}-${card.issue}`}
              className={`paper-card${card.current ? ' current' : ''}`}
              onClick={() => openIssueEdit(card.issue)}>
              {paperPrefs.layout === 'grid' && (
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
              )}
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
                    : ` · 승인 기사 ${approvedCountOf(card.issue)}건 · 조회수 ${publicViews[card.pubId] ?? Number(card.views) ?? 0}회`}
                </p>
                <div className="row wrap paper-card-actions"
                  onClick={(e) => e.stopPropagation()}>
                  {card.current ? (
                    <>
                      <button className="primary" onClick={() => goPreview()}>미리보기</button>
                      <button onClick={() => openIssueEdit(card.issue)}>
                        {editingThis && isPastEdit ? '편집 중' : '기사 검토'}
                      </button>
                    </>
                  ) : (
                    <>
                      <button className="primary" onClick={() => setArchive(String(card.issue))}>미리보기</button>
                      {isPubId(card.pubId) && !card.publicHidden && (
                        <button onClick={() => copyText(
                          parentLink(card.pubId),
                          `제${card.issue}호 학부모용 링크`, showToast)}>
                          링크 복사
                        </button>
                      )}
                      <button onClick={() => openIssueEdit(card.issue)}>
                        {editingThis && isPastEdit ? '편집 중' : '편집'}
                      </button>
                      <button disabled={busy} title="승인 기사와 템플릿·디자인을 현재 호로 복제해요"
                        onClick={() => duplicatePastIssue?.(card)}>
                        새 호로 복제
                      </button>
                      <button className="danger" disabled={busy}
                        onClick={() => deletePublishedIssue(card)}>
                        삭제
                      </button>
                      <details className="paper-more">
                        <summary>공개 관리</summary>
                        <div className="row wrap paper-more-actions">
                          {isPubId(card.pubId) && !card.publicHidden ? (
                            <>
                              <button onClick={() => window.open(
                                parentLink(card.pubId), '_blank', 'noopener,noreferrer')}>
                                인터넷 신문 보기
                              </button>
                              <button disabled={busy} onClick={() => republishPublicIssue(card)}>
                                공개본 다시 만들기
                              </button>
                              <button disabled={busy} onClick={() => togglePublicVisibility(card)}>
                                공개 중단
                              </button>
                              <button type="button" onClick={() => setQrModal({
                                title: `제${card.issue}호 학부모용 QR`,
                                big: `${room.name} 제${card.issue}호`,
                                note: 'QR을 찍으면 발행신문이 바로 열려요.',
                                link: parentLink(card.pubId),
                              })}>QR 크게 보기</button>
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
                        </div>
                      </details>
                    </>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    )}

    <details className="papers-all-pdf">
      <summary>모든 신문 PDF로 보내기</summary>
      <label className="check-row">
        <input type="checkbox" checked={includeCurrent}
          onChange={(e) => setIncludeCurrent(e.target.checked)} />
        만드는 중인 제{currentIssue}호도 포함
      </label>
      <button className="archive-all-btn"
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
    </details>
    {qrModal && <QrModal {...qrModal} onClose={() => setQrModal(null)} />}
  </section>
</main>
  );
}
