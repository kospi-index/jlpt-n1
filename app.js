'use strict';
/* =========================================================
   N1 Vocabulary — app.js

   파일 구성 (위에서 아래 순서)
   ① 상수/설정          ② 유틸(날짜·문자열·채점)
   ③ SRS(복습 주기)     ④ 퀴즈 엔진       ⑤ 통계 계산
   ⑥ 저장소 어댑터 + Store(상태 관리)
   ---- 여기까지는 화면과 무관한 "순수 로직" (tests/에서 단위 테스트) ----
   ⑦ 발음(Speech)       ⑧ 테마            ⑨ UI 공통(토스트·시트·헤더)
   ⑩ 화면(Views): 홈 / 단어장 / 퀴즈 / 오답노트 / 통계 / 설정
   ⑪ App(라우터·초기화)

   나중에 로그인·동기화를 붙일 때는 ⑥의 LocalStorageAdapter와 같은
   load()/save() 모양의 원격 어댑터를 만들어 Store.init()에 넘기면 됩니다.
   ========================================================= */

/* ---------- ① 상수 / 설정 ---------- */
const APP_VERSION = '1.0.0';
const STORAGE_KEY = 'n1v:data:v1';      // localStorage 키 (index.html의 테마 스크립트도 같은 키 사용)
const SCHEMA_VERSION = 1;               // 저장 데이터 형식 버전 (형식이 바뀌면 migrate()에서 변환)

// 복습 단계별 다음 복습까지의 일수. stage 0 = 학습 중(오늘 다시), 1→1일, 2→3일, 3→7일, 4→14일, 5→30일
const SRS_INTERVALS = [0, 1, 3, 7, 14, 30];
const MAX_STAGE = SRS_INTERVALS.length - 1;
const LONG_TERM_STAGE = 3;              // 이 단계(복습 간격 7일) 이상이면 '장기 기억'
const AGAIN_REINSERT_GAP = 3;           // '모름' 카드는 몇 장 뒤에 다시 보여 줄지
const WRONG_CLEARED_STREAK = 3;         // 오답 단어를 퀴즈에서 연속으로 맞힌 횟수가 이 이상이면 '극복' 표시

const DEFAULT_POS_LABELS = { noun: '명사', verb: '동사', 'i-adj': 'い형용사', 'na-adj': 'な형용사', adverb: '부사', other: '기타' };
const STATUS_LABELS = { new: '새 단어', learning: '학습 중', known: '암기 완료', longterm: '장기 기억' };

const DEFAULT_SETTINGS = {
  theme: 'system',      // system | light | dark
  dailyGoal: 20,        // 하루 학습 목표(단어 수)
  newPerDay: 10,        // 하루 새 단어 수
  speechRate: 0.9,      // 발음 속도
  kanjiOpen: true,      // 한자 풀이 영역을 펼쳐 둘지 (기존 기록에 없어도 migrate()가 기본값을 채움)
  quiz: { type: 'meaning', mode: 'choice', scope: 'all', count: 10 } // 마지막 퀴즈 설정 기억
};
const SETTING_LIMITS = { dailyGoal: [5, 200, 5], newPerDay: [0, 50, 5] }; // [최소, 최대, 증감 단위]

const QUIZ_TYPES = {
  meaning: { label: '단어 → 뜻', prompt: '이 단어의 뜻은?', placeholder: '한국어 뜻을 입력하세요 (예: 염려)' },
  word:    { label: '뜻 → 단어', prompt: '이 뜻을 가진 일본어 단어는?', placeholder: '일본어 단어 입력 (한자 또는 히라가나)' },
  reading: { label: '한자 → 읽기', prompt: '이 단어는 어떻게 읽을까요?', placeholder: '히라가나로 입력하세요' }
};
const QUIZ_SCOPES = { all: '전체', studied: '학습한 단어', fav: '즐겨찾기', wrong: '오답노트' };

/* ---------- ② 유틸 ---------- */
const pad2 = (n) => String(n).padStart(2, '0');

/** 기기 현지 시간 기준 'YYYY-MM-DD' (자정에 날짜가 바뀜) */
function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
/** 날짜 키에 n일 더하기 (월/연 경계, 서머타임 안전) */
function addDays(key, n) {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return dateKey(d);
}
/** b - a 일수 */
function diffDays(a, b) {
  return Math.round((parseKey(b) - parseKey(a)) / 86400000);
}
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
function formatKey(key, withWeekday = false) {
  const d = parseKey(key);
  return `${d.getMonth() + 1}/${d.getDate()}` + (withWeekday ? ` (${WEEKDAYS[d.getDay()]})` : '');
}

/** 피셔-예이츠 셔플 (원본은 그대로 두고 새 배열 반환) */
function shuffle(arr, rand = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function escapeHTML(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 가타카나 → 히라가나 */
function toHiragana(s) {
  return String(s ?? '').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}
/** 읽기 비교용 정규화: 전각/반각 통일, 가타카나→히라가나, 공백·문장부호 제거 */
function normalizeKana(s) {
  return toHiragana(String(s ?? '').normalize('NFKC')).replace(/[\s・。、.,!?！？「」]/g, '');
}
/** 한국어 뜻 비교용 정규화: 괄호 설명 제거, 공백·문장부호 제거 */
function normalizeKo(s) {
  return String(s ?? '').normalize('NFKC').replace(/\([^)]*\)/g, '').replace(/[\s~·.,!?'"…\-]/g, '').toLowerCase();
}
/** '파악하다'와 '파악', '애매함'과 '애매하다'를 같은 답으로 보기 위해 어미를 떼어 낸 어간 */
const KO_SUFFIXES = ['하게', '하다', '한다', '했다', '함', '한', '히', '다'];
function koStem(s) {
  for (const suf of KO_SUFFIXES) {
    if (s.length > suf.length && s.endsWith(suf)) return s.slice(0, -suf.length);
  }
  return s;
}

/** 단어의 모든 인정 읽기 (기본 읽기 + altReadings) */
function readingsOf(w) {
  return [w.reading, ...(Array.isArray(w.altReadings) ? w.altReadings : [])];
}

/** 직접 입력 채점: 한국어 뜻 */
function isMeaningMatch(input, meanings) {
  const a = normalizeKo(input);
  if (!a) return false;
  return meanings.some((m) => {
    const b = normalizeKo(m);
    return !!b && (a === b || koStem(a) === koStem(b));
  });
}
/** 직접 입력 채점: 일본어 단어 (한자 표기 또는 히라가나 읽기 모두 인정) */
function isWordMatch(input, w) {
  const raw = String(input ?? '').normalize('NFKC').replace(/\s/g, '');
  if (!raw) return false;
  return raw === w.word || readingsOf(w).includes(normalizeKana(raw));
}
/** 직접 입력 채점: 읽기 (가타카나로 입력해도 인정) */
function isReadingMatch(input, w) {
  const a = normalizeKana(input);
  return !!a && readingsOf(w).includes(a);
}
function checkAnswer(type, input, w) {
  if (type === 'meaning') return isMeaningMatch(input, w.meanings);
  if (type === 'word') return isWordMatch(input, w);
  return isReadingMatch(input, w);
}
/** 문제 유형별 정답 표시 문자열 */
function answerText(w, type) {
  if (type === 'meaning') return w.meanings.join(', ');
  if (type === 'word') return w.word;
  return w.reading;
}
/** 두 단어가 같은 뜻을 하나라도 공유하는지 (퀴즈 오답 보기에서 제외하기 위함) */
function sharesMeaning(a, b) {
  const set = new Set(a.meanings.map(normalizeKo));
  return b.meanings.some((m) => set.has(normalizeKo(m)));
}

/** 검색: 일본어 표기, 히라가나(가타카나 입력 허용), 한국어 뜻 부분 일치 */
function matchesQuery(w, query) {
  const q = String(query ?? '').normalize('NFKC').trim().toLowerCase();
  if (!q) return true;
  const qh = toHiragana(q).replace(/\s/g, '');
  return w.word.includes(q)
    || readingsOf(w).some((r) => r.includes(qh))
    || w.meanings.some((m) => m.toLowerCase().includes(q) || normalizeKo(m).includes(normalizeKo(q)));
}

/** 예문에서 표제어(동사·い형용사는 활용을 고려해 어간)를 찾아 강조 표시한 HTML */
function highlightExample(w) {
  const ex = w.example || '';
  const stem = (w.pos === 'verb' || w.pos === 'i-adj') && w.word.length > 1 ? w.word.slice(0, -1) : w.word;
  const i = ex.indexOf(stem);
  if (i < 0) return escapeHTML(ex);
  return escapeHTML(ex.slice(0, i)) + `<mark class="hl">${escapeHTML(stem)}</mark>` + escapeHTML(ex.slice(i + stem.length));
}

/* ---------- 한자 풀이용 순수 함수 ---------- */
const KANJI_RE = /[㐀-鿿々]/;

/** 단어에서 한자만 순서대로 추출 (중복 제거) */
function extractKanji(word) {
  return [...new Set(Array.from(String(word ?? '')).filter((c) => KANJI_RE.test(c)))];
}
/** 한국식 한자 표기. 히라가나가 섞인 단어는 제외하고, 한자로만 된 단어에서 모양이 다를 때만 반환 */
function koreanForm(word, kanjiMap, overrides = {}) {
  if (!word || Array.from(word).some((c) => !KANJI_RE.test(c))) return null;
  const kr = overrides[word] || Array.from(word).map((c) => (kanjiMap[c] && kanjiMap[c].kr) || c).join('');
  return kr !== word ? kr : null;
}
/** 훈독 표기 'か.ける' → 'か(ける)' (점 뒤는 오쿠리가나) */
function formatKun(s) {
  return String(s).replace(/\.(.+)$/, '($1)').replace('.', '');
}

/* ---------- ③ SRS: 간소화한 Anki식 복습 스케줄 ---------- */
const SRS = {
  /**
   * 카드 평가 결과로 새 진도 객체를 만든다 (원본은 변경하지 않음)
   * - good(암기 완료): 단계 +1, 다음 복습 = 오늘 + SRS_INTERVALS[단계]
   * - hard(헷갈림):    단계 유지, 다음 복습 = 내일
   * - again(모름):     단계 0으로, 오늘 다시
   */
  rate(prev, rating, today) {
    const p = Object.assign(
      { stage: 0, due: null, reps: 0, lapses: 0, lastRating: null, lastReviewed: null, firstSeen: null },
      prev || {}
    );
    if (rating === 'good') {
      p.stage = Math.min(p.stage + 1, MAX_STAGE);
      p.due = addDays(today, SRS_INTERVALS[p.stage]);
    } else if (rating === 'hard') {
      p.due = addDays(today, 1);
    } else if (rating === 'again') {
      if (p.stage > 0) p.lapses += 1; // 외웠던 단어를 잊은 횟수
      p.stage = 0;
      p.due = today;
    } else {
      throw new Error(`알 수 없는 평가: ${rating}`);
    }
    p.reps += 1;
    p.lastRating = rating;
    p.lastReviewed = today;
    p.firstSeen = p.firstSeen || today;
    p.updatedAt = Date.now(); // 기기 간 동기화 시 최신 기록 판별용
    return p;
  },
  /** 버튼 아래에 보여 줄 "다음 복습" 안내 */
  nextLabel(prev, rating) {
    if (rating === 'again') return '오늘 다시';
    if (rating === 'hard') return '1일 후';
    const stage = Math.min((prev ? prev.stage : 0) + 1, MAX_STAGE);
    return `${SRS_INTERVALS[stage]}일 후`;
  },
  status(p) {
    if (!p) return 'new';
    if (p.stage === 0) return 'learning';
    return p.stage >= LONG_TERM_STAGE ? 'longterm' : 'known';
  },
  /** '암기 완료'로 집계할지 (마지막 평가 기준 1단계 이상) */
  isMemorized(p) {
    return !!p && p.stage >= 1;
  },
  /**
   * 오늘의 학습 대기열 만들기
   * @returns {{reviews: string[], news: string[]}} 복습할 단어 id, 새 단어 id
   */
  buildQueue(words, progress, today, newLimit, newDoneToday) {
    const reviews = words
      .filter((w) => { const p = progress[w.id]; return p && p.due && p.due <= today; })
      .sort((a, b) => {
        const pa = progress[a.id], pb = progress[b.id];
        return pa.due < pb.due ? -1 : pa.due > pb.due ? 1 : pa.stage - pb.stage;
      })
      .map((w) => w.id);
    const remain = Math.max(0, newLimit - newDoneToday);
    const news = words.filter((w) => !progress[w.id]).slice(0, remain).map((w) => w.id);
    return { reviews, news };
  }
};

/* ---------- ④ 퀴즈 엔진 ---------- */
const QuizEngine = {
  /** 읽기 퀴즈는 한자가 들어간 단어만 출제 */
  eligible(w, type) {
    return type !== 'reading' || /[㐀-鿿々]/.test(w.word);
  },
  /** 4지선다 보기: 정답 1 + 오답 3 (같은 품사 우선, 같은 뜻을 가진 단어는 제외) */
  buildChoices(w, all, type, rand = Math.random) {
    const answer = answerText(w, type);
    const others = all.filter((o) => o.id !== w.id && this.eligible(o, type) && !sharesMeaning(w, o));
    const ordered = shuffle(others.filter((o) => o.pos === w.pos), rand)
      .concat(shuffle(others.filter((o) => o.pos !== w.pos), rand));
    const used = new Set([answer]);
    const picks = [];
    for (const o of ordered) {
      const t = answerText(o, type);
      if (used.has(t)) continue;
      if (type === 'reading' && readingsOf(w).includes(t)) continue;
      used.add(t);
      picks.push({ text: t, wordId: o.id, correct: false });
      if (picks.length === 3) break;
    }
    return shuffle([{ text: answer, wordId: w.id, correct: true }, ...picks], rand);
  },
  /** 문제 목록 생성 (출제 순서 무작위) */
  makeQuestions(pool, all, { type, mode, count }, rand = Math.random) {
    return shuffle(pool.filter((w) => this.eligible(w, type)), rand)
      .slice(0, count)
      .map((w) => ({
        wordId: w.id,
        choices: mode === 'choice' ? this.buildChoices(w, all, type, rand) : null,
        result: null
      }));
  }
};

/* ---------- ⑤ 통계 계산 ---------- */
const StatsCalc = {
  isActive(d) {
    return !!d && ((d.words && d.words.length > 0) || d.quizTotal > 0);
  },
  /** 연속 학습 일수: 오늘 아직 안 했으면 어제부터 거꾸로 센다 (오늘 하면 이어짐) */
  streak(daily, today) {
    let k = today;
    if (!this.isActive(daily[k])) k = addDays(k, -1);
    let n = 0;
    while (this.isActive(daily[k])) { n++; k = addDays(k, -1); }
    return n;
  },
  longest(daily) {
    const keys = Object.keys(daily).filter((k) => this.isActive(daily[k])).sort();
    let best = 0, cur = 0, prev = null;
    for (const k of keys) {
      cur = prev && addDays(prev, 1) === k ? cur + 1 : 1;
      best = Math.max(best, cur);
      prev = k;
    }
    return best;
  },
  lastDays(daily, today, n) {
    const out = [];
    for (let i = n - 1; i >= 0; i--) {
      const key = addDays(today, -i);
      const d = daily[key] || {};
      out.push({ key, studied: (d.words || []).length, quizTotal: d.quizTotal || 0, quizCorrect: d.quizCorrect || 0 });
    }
    return out;
  }
};

/* ---------- ⑥ 저장소 어댑터 + Store ---------- */
/**
 * localStorage 어댑터. 동기화 기능을 추가할 때는 같은 load()/save(data) 모양으로
 * 서버(예: Firebase, Supabase)와 통신하는 어댑터를 만들어 교체한다.
 */
class LocalStorageAdapter {
  constructor(key) { this.key = key; }
  load() {
    try {
      const raw = localStorage.getItem(this.key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      console.warn('저장된 기록을 읽지 못했습니다.', e);
      return null;
    }
  }
  save(data) {
    try {
      localStorage.setItem(this.key, JSON.stringify(data));
      return true;
    } catch (e) {
      console.warn('기록 저장 실패 (사파리 개인정보 보호 모드 또는 저장 공간 부족)', e);
      return false;
    }
  }
}
/** 테스트·저장소 사용 불가 환경용 메모리 어댑터 */
class MemoryAdapter {
  constructor(initial = null) { this.value = initial; }
  load() { return this.value ? JSON.parse(JSON.stringify(this.value)) : null; }
  save(data) { this.value = JSON.parse(JSON.stringify(data)); return true; }
}

function createDefaultData() {
  return {
    schemaVersion: SCHEMA_VERSION,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    progress: {},   // { 단어id: {stage, due, reps, lapses, lastRating, lastReviewed, firstSeen, updatedAt} }
    favorites: {},  // { 단어id: 추가한 시각 }
    wrong: {},      // { 단어id: {count, lastAt, streak} }
    daily: {},      // { 'YYYY-MM-DD': {words[], newIds[], reviews, quizTotal, quizCorrect, extraNew} }
    quizTotals: { total: 0, correct: 0 }
  };
}

/** 저장된(또는 가져온) 데이터를 현재 형식에 맞게 보정한다 */
function migrate(raw) {
  const base = createDefaultData();
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(raw)) return base;
  const out = Object.assign({}, base, raw);
  out.settings = Object.assign({}, base.settings, isObj(raw.settings) ? raw.settings : {});
  out.settings.quiz = Object.assign({}, base.settings.quiz, isObj(raw.settings && raw.settings.quiz) ? raw.settings.quiz : {});
  for (const k of ['progress', 'favorites', 'wrong', 'daily']) if (!isObj(out[k])) out[k] = {};
  if (!isObj(out.quizTotals)) out.quizTotals = { total: 0, correct: 0 };
  // (향후 schemaVersion 2 이상이 생기면 여기서 단계별로 변환)
  out.schemaVersion = SCHEMA_VERSION;
  return out;
}

const Store = {
  adapter: null,
  data: null,
  listeners: [],
  saveFailed: false,

  init(adapter) {
    this.adapter = adapter;
    this.data = migrate(adapter.load());
  },
  save() {
    this.data.updatedAt = Date.now();
    const ok = this.adapter.save(this.data);
    if (!ok && !this.saveFailed) {
      this.saveFailed = true;
      if (typeof UI !== 'undefined' && UI.toast) UI.toast('기록을 저장하지 못했어요. 개인정보 보호 모드인지 확인해 주세요.', 4000);
    }
    this.listeners.forEach((fn) => fn());
  },
  onChange(fn) { this.listeners.push(fn); },
  replace(data) { this.data = migrate(data); this.save(); },
  get settings() { return this.data.settings; },

  /** 날짜별 기록. create=false면 없을 때 null 반환 */
  day(key = dateKey(), create = true) {
    let e = this.data.daily[key];
    if (!e) {
      if (!create) return null;
      e = this.data.daily[key] = {};
    }
    if (!Array.isArray(e.words)) e.words = [];
    if (!Array.isArray(e.newIds)) e.newIds = [];
    for (const k of ['reviews', 'quizTotal', 'quizCorrect', 'extraNew']) if (typeof e[k] !== 'number') e[k] = 0;
    return e;
  },

  /** 암기 카드 평가 기록 */
  recordRating(id, rating, today = dateKey()) {
    const prev = this.data.progress[id];
    const p = SRS.rate(prev, rating, today);
    this.data.progress[id] = p;
    const d = this.day(today);
    const firstToday = !d.words.includes(id);
    if (firstToday) d.words.push(id);
    if (!prev && !d.newIds.includes(id)) d.newIds.push(id);
    d.reviews += 1;
    this.save();
    return { prev, progress: p, day: d, firstToday };
  },

  /** 퀴즈 결과 기록 (틀리면 오답노트에 자동 저장) */
  recordQuiz(id, correct, today = dateKey()) {
    const d = this.day(today);
    d.quizTotal += 1;
    this.data.quizTotals.total += 1;
    if (correct) {
      d.quizCorrect += 1;
      this.data.quizTotals.correct += 1;
      const w = this.data.wrong[id];
      if (w) w.streak = (w.streak || 0) + 1;
    } else {
      const w = this.data.wrong[id] || { count: 0, lastAt: 0, streak: 0 };
      w.count += 1;
      w.lastAt = Date.now();
      w.streak = 0;
      this.data.wrong[id] = w;
    }
    this.save();
  },

  toggleFavorite(id) {
    const fav = this.data.favorites;
    if (fav[id]) delete fav[id]; else fav[id] = Date.now();
    this.save();
    return !!fav[id];
  },
  removeWrong(id) { delete this.data.wrong[id]; this.save(); },
  clearWrong() { this.data.wrong = {}; this.save(); }
};

/* =========================================================
   여기부터는 브라우저 화면 관련 코드
   ========================================================= */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const Icons = {
  speaker: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3l-5.5 2.9 1-6.2L3 9.6l6.2-.9z"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'
};

/* ---------- ⑦ 발음 (Web Speech API) ---------- */
const Speech = {
  supported: false,
  voice: null,
  voicesLoaded: false,

  init() {
    this.supported = typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
    if (!this.supported) return;
    const load = () => {
      const voices = window.speechSynthesis.getVoices();
      if (voices.length) {
        this.voicesLoaded = true;
        this.voice = this.pickVoice(voices);
      }
    };
    load();
    // 크롬·사파리는 음성 목록을 비동기로 불러오므로 이벤트로 다시 확인
    if (window.speechSynthesis.addEventListener) window.speechSynthesis.addEventListener('voiceschanged', load);
    else window.speechSynthesis.onvoiceschanged = load;
    setTimeout(load, 1500);
  },
  /** 일본어 음성 중 품질이 좋은 것을 우선 선택 */
  pickVoice(voices) {
    const ja = voices.filter((v) => /^ja([-_]|$)/i.test(v.lang));
    if (!ja.length) return null;
    const preferred = ['Kyoko', 'O-ren', 'Otoya', 'Hattori', 'Google 日本語', 'Nanami', 'Haruka'];
    for (const name of preferred) {
      const v = ja.find((x) => x.name.includes(name));
      if (v) return v;
    }
    return ja.find((v) => v.localService) || ja[0];
  },
  /** ok | unknown(목록 로딩 전) | no-ja(일본어 음성 없음) | unsupported */
  status() {
    if (!this.supported) return 'unsupported';
    if (this.voice) return 'ok';
    return this.voicesLoaded ? 'no-ja' : 'unknown';
  },
  speak(text, btn) {
    const st = this.status();
    if (st === 'unsupported') { UI.toast('이 브라우저는 음성 재생을 지원하지 않아요.'); return false; }
    if (st === 'no-ja') { UI.toast('이 기기에 일본어 음성이 없어요. 설정 → 발음에서 설치 방법을 확인하세요.', 3500); return false; }
    const synth = window.speechSynthesis;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ja-JP';
    if (this.voice) u.voice = this.voice;
    u.rate = Store.settings.speechRate || 0.9;
    const clear = () => $$('.speak-btn.speaking').forEach((b) => b.classList.remove('speaking'));
    u.onstart = () => { clear(); if (btn) btn.classList.add('speaking'); };
    u.onend = clear;
    u.onerror = (e) => {
      clear();
      if (e.error !== 'interrupted' && e.error !== 'canceled') UI.toast('발음을 재생하지 못했어요.');
    };
    // 재생 중이면 멈추고 새로 재생 (사파리는 cancel 직후 speak가 무시될 수 있어 잠깐 지연)
    if (synth.speaking || synth.pending) {
      synth.cancel();
      setTimeout(() => synth.speak(u), 60);
    } else {
      synth.speak(u);
    }
    return true;
  },
  statusInfo() {
    switch (this.status()) {
      case 'ok': return { cls: 'ok', text: `일본어 음성 사용 가능 · ${this.voice.name}` };
      case 'unknown': return { cls: '', text: '음성 목록을 확인하는 중이에요. 아래 테스트 버튼으로 확인해 보세요.' };
      case 'no-ja': return { cls: 'ng', text: '이 기기에서 일본어 음성을 찾지 못했어요. 아이폰·아이패드: 설정 → 손쉬운 사용 → 읽기 및 말하기 → 음성 → 일본어. 맥: 시스템 설정 → 손쉬운 사용 → 읽기 및 말하기 → 시스템 음성 → 음성 관리에서 일본어 음성을 추가한 뒤 새로고침하세요.' };
      default: return { cls: 'ng', text: '이 브라우저는 음성 합성(Speech Synthesis)을 지원하지 않아요. 최신 Safari 또는 Chrome을 사용해 주세요.' };
    }
  }
};

/* ---------- ⑧ 테마 (시스템 / 라이트 / 다크) ---------- */
const Theme = {
  mq: null,
  init() {
    this.mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = () => { if (Store.settings.theme === 'system') this.apply(); };
    if (this.mq.addEventListener) this.mq.addEventListener('change', onSystemChange);
    else if (this.mq.addListener) this.mq.addListener(onSystemChange); // 구형 사파리
    this.apply();
  },
  apply() {
    const s = Store.settings.theme;
    const t = s === 'system' ? (this.mq && this.mq.matches ? 'dark' : 'light') : s;
    document.documentElement.dataset.theme = t;
    $$('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', t === 'dark' ? '#121418' : '#FAF8F3'));
  }
};

/* ---------- ⑨ UI 공통 ---------- */
const UI = {
  toastTimer: null,
  lastFocus: null,

  toast(msg, ms = 2400) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    el.style.animation = 'none';
    void el.offsetHeight; // 애니메이션 재시작
    el.style.animation = '';
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  },

  openSheet(title, html, onMount) {
    this.lastFocus = document.activeElement;
    $('#sheetTitle').textContent = title;
    $('#sheetBody').innerHTML = html;
    $('#sheetBackdrop').hidden = false;
    document.body.style.overflow = 'hidden';
    if (onMount) onMount($('#sheetBody'));
    $('#sheetClose').focus({ preventScroll: true });
  },
  closeSheet() {
    const bd = $('#sheetBackdrop');
    if (!bd || bd.hidden) return;
    bd.hidden = true;
    document.body.style.overflow = '';
    $('#sheetBody').innerHTML = '';
    if (this.lastFocus && document.contains(this.lastFocus)) this.lastFocus.focus({ preventScroll: true });
  },
  isSheetOpen() {
    const bd = $('#sheetBackdrop');
    return !!bd && !bd.hidden;
  },

  /** 상단 진행률과 오답 배지 갱신 */
  updateHeader() {
    if (!Store.data) return;
    const d = Store.day(dateKey(), false);
    const n = d ? d.words.length : 0;
    const goal = Store.settings.dailyGoal;
    const pct = Math.min(100, Math.round((n / goal) * 100));
    $('#todayCount').textContent = n;
    $('#todayGoal').textContent = goal;
    $('#todayFill').style.width = pct + '%';
    $('#todayFill').classList.toggle('done', n >= goal);
    $('#todayBar').setAttribute('aria-valuenow', String(pct));
    const wrongCount = App.words.length ? Object.keys(Store.data.wrong).filter((id) => App.byId.has(id)).length : 0;
    const badge = $('#wrongBadge');
    badge.hidden = wrongCount === 0;
    badge.textContent = wrongCount > 99 ? '99+' : String(wrongCount);
  }
};

/* 작은 HTML 조각들 */
function speakBtn(text, label = '발음 듣기') {
  const st = Speech.status();
  const off = st === 'no-ja' || st === 'unsupported';
  return `<button type="button" class="speak-btn${off ? ' unavailable' : ''}" data-speak="${escapeHTML(text)}" aria-label="${label}" title="${off ? '일본어 음성을 사용할 수 없어요' : label}">${Icons.speaker}</button>`;
}
function starBtn(id) {
  const on = !!Store.data.favorites[id];
  return `<button type="button" class="star-btn${on ? ' on' : ''}" data-fav="${escapeHTML(id)}" aria-pressed="${on}" aria-label="즐겨찾기" title="즐겨찾기">${Icons.star}</button>`;
}
function posTag(w) {
  return `<span class="pos-tag">${escapeHTML(App.posLabel(w.pos))}</span>`;
}
function exampleBlock(w) {
  return `<div class="example">
      <div class="example-jp"><span lang="ja">${highlightExample(w)}</span>${speakBtn(w.example, '예문 듣기')}</div>
      <div class="example-ko">${escapeHTML(w.exampleKo)}</div>
    </div>`;
}
/**
 * 한자 풀이 영역 (접기/펼치기). kanji.json이 없거나 한자 정보가 없으면 빈 문자열.
 * 열림 상태는 설정(kanjiOpen)에 저장되어 카드·단어장에서 함께 유지된다.
 */
function kanjiPanelHTML(w) {
  const chars = extractKanji(w.word).filter((c) => App.kanji[c]);
  if (!chars.length) return '';
  const kr = koreanForm(w.word, App.kanji, App.wordKr);
  const items = chars.map((c) => {
    const k = App.kanji[c];
    const on = k.on && k.on.length ? k.on.map(escapeHTML).join('・') : '';
    const kun = k.kun && k.kun.length ? k.kun.map((x) => escapeHTML(formatKun(x))).join('・') : '';
    return `<li class="kanji-item">
        <div class="kanji-glyph" lang="ja">${escapeHTML(c)}</div>
        <div class="kanji-info">
          <div class="kanji-ko">${escapeHTML(k.ko || '한국식 훈음 없음')}${k.kr ? ` <span class="kr-form" title="한국 한자 표기">한국 한자 <b lang="zh-Hant">${escapeHTML(k.kr)}</b></span>` : ''}</div>
          <div class="kanji-meaning">${escapeHTML(k.meaning)}</div>
          <dl class="kanji-readings" lang="ja">
            <div><dt>음독</dt><dd>${on || '<span class="none">-</span>'}</dd></div>
            <div><dt>훈독</dt><dd>${kun || '<span class="none">-</span>'}</dd></div>
          </dl>
          ${k.note ? `<div class="kanji-note">※ ${escapeHTML(k.note)}</div>` : ''}
        </div>
      </li>`;
  }).join('');
  return `<details class="kanji-panel"${Store.settings.kanjiOpen !== false ? ' open' : ''}>
      <summary><span>한자 풀이</span><small>${chars.length}자</small></summary>
      <div class="kanji-body">
        ${kr ? `<div class="kanji-kr">한국 한자 표기 <b lang="zh-Hant">${escapeHTML(kr)}</b></div>` : ''}
        <ul class="kanji-list">${items}</ul>
        ${w.kanjiNote ? `<div class="kanji-connect"><b>단어와의 연결</b><p>${escapeHTML(w.kanjiNote)}</p></div>` : ''}
        <p class="kanji-foot">한자 뜻을 바탕으로 이해를 돕는 풀이이며, 공식 어원 설명은 아니에요.</p>
      </div>
    </details>`;
}
function readingHTML(w) {
  const alt = (w.altReadings || []).length ? ` <small>(${w.altReadings.map(escapeHTML).join(', ')})</small>` : '';
  return `${escapeHTML(w.reading)}${alt}`;
}
function emptyState(icon, title, desc, actionHTML = '') {
  return `<div class="empty"><div class="empty-icon" aria-hidden="true">${icon}</div><h3>${title}</h3><p>${desc}</p>${actionHTML}</div>`;
}
function stepperHTML(key, value) {
  const [min, max, step] = SETTING_LIMITS[key];
  return `<div class="stepper" data-stepper="${key}">
      <button type="button" class="btn" data-step="-${step}" aria-label="줄이기">−</button>
      <input class="input" type="number" inputmode="numeric" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="값">
      <button type="button" class="btn" data-step="${step}" aria-label="늘리기">+</button>
    </div>`;
}
/** 숫자 스테퍼 동작 연결: 값이 바뀌면 설정에 저장 */
function bindSteppers(root, onChange) {
  $$('[data-stepper]', root).forEach((box) => {
    const key = box.dataset.stepper;
    const [min, max] = SETTING_LIMITS[key];
    const input = $('input', box);
    const commit = (v) => {
      v = Math.round(Number(v));
      if (!Number.isFinite(v)) v = Store.settings[key];
      v = Math.min(max, Math.max(min, v));
      input.value = v;
      if (v === Store.settings[key]) return;
      Store.settings[key] = v;
      Store.save();
      if (onChange) onChange(key, v);
    };
    $$('[data-step]', box).forEach((b) => b.addEventListener('click', () => commit(Number(input.value) + Number(b.dataset.step))));
    input.addEventListener('change', () => commit(input.value));
  });
}

/* ---------- ⑩ 화면(Views) ---------- */
const Views = {};

/* ===== 홈: 단어 암기 카드 ===== */
Views.home = {
  title: '홈',
  el: null,
  revealed: false,

  render(el) {
    this.el = el;
    el.classList.remove('is-study'); // 모바일 한 화면 레이아웃은 카드 화면에서만 사용
    const s = App.ensureSession();
    // 데이터에서 삭제된 단어가 대기열에 있으면 건너뜀
    while (s.queue.length && !App.byId.has(s.queue[0])) s.queue.shift();
    if (!s.queue.length) return this.renderDone(el, s);

    const id = s.queue[0];
    const w = App.byId.get(id);
    const progress = Store.data.progress;
    const p = progress[id];
    const newLeft = s.queue.filter((x) => !progress[x]).length;
    const reviewLeft = s.queue.length - newLeft;
    const status = SRS.status(p);
    this.revealed = false;
    el.classList.add('is-study');

    el.innerHTML = `
      <div class="session-meta">
        <strong>${escapeHTML(s.label)}</strong>
        <div class="pills">
          ${reviewLeft ? `<span class="pill review">복습 ${reviewLeft}</span>` : ''}
          ${newLeft ? `<span class="pill new">새 단어 ${newLeft}</span>` : ''}
        </div>
      </div>
      <div class="flashcard" id="card" tabindex="0" role="button" aria-label="카드를 눌러 뜻 보기">
        <div class="flashcard-inner">
          <section class="card-face card-front">
            <div class="card-top">${posTag(w)}<div class="card-top-right">${starBtn(id)}${speakBtn(w.reading)}</div></div>
            <div class="card-front-body"><div class="card-word${w.word.length >= 9 ? ' xlong' : w.word.length >= 7 ? ' long' : ''}" lang="ja">${escapeHTML(w.word)}</div></div>
            <div class="card-hint">${status === 'new' ? '<b>NEW</b> · ' : `${STATUS_LABELS[status]} · `}탭해서 뜻 보기</div>
          </section>
          <section class="card-face card-back" aria-hidden="true">
            <div class="card-top">${posTag(w)}<div class="card-top-right">${starBtn(id)}${speakBtn(w.reading)}</div></div>
            <div class="card-back-body">
              <div class="back-head">
                <span class="back-word" lang="ja">${escapeHTML(w.word)}</span>
                <span class="back-reading" lang="ja">${readingHTML(w)}</span>
              </div>
              <div class="back-meaning">${escapeHTML(w.meanings.join(', '))}</div>
              ${w.note ? `<div class="back-note">💡 ${escapeHTML(w.note)}</div>` : ''}
              ${exampleBlock(w)}
              ${kanjiPanelHTML(w)}
            </div>
          </section>
        </div>
      </div>
      <div id="cardActions"></div>
      <p class="kbd-hint"><kbd>Space</kbd> 뒤집기 · <kbd>1</kbd> 모름 · <kbd>2</kbd> 헷갈림 · <kbd>3</kbd> 암기 완료 · <kbd>P</kbd> 발음</p>`;

    $('#card', el).addEventListener('click', (e) => {
      if (e.target.closest('[data-speak], [data-fav], .kanji-panel')) return; // 카드 안의 버튼·한자 풀이는 뒤집기 제외
      this.flip();
    });
    this.renderActions();
  },

  flip() {
    const card = $('#card', this.el);
    if (!card) return;
    const flipped = card.classList.toggle('flipped');
    $('.card-front', card).setAttribute('aria-hidden', String(flipped));
    $('.card-back', card).setAttribute('aria-hidden', String(!flipped));
    card.setAttribute('aria-label', flipped ? '카드를 눌러 앞면 보기' : '카드를 눌러 뜻 보기');
    if (!this.revealed) {
      this.revealed = true;
      this.renderActions();
    }
  },

  renderActions() {
    const box = $('#cardActions', this.el);
    if (!this.revealed) {
      box.innerHTML = `<button class="btn btn-primary btn-block reveal-btn" id="revealBtn">정답 보기</button>`;
      $('#revealBtn', box).addEventListener('click', () => this.flip());
      return;
    }
    const prev = Store.data.progress[App.session.queue[0]];
    box.innerHTML = `
      <div class="rate-bar">
        <button class="rate-btn again" data-rate="again">모름<small>${SRS.nextLabel(prev, 'again')}</small></button>
        <button class="rate-btn hard" data-rate="hard">헷갈림<small>${SRS.nextLabel(prev, 'hard')}</small></button>
        <button class="rate-btn good" data-rate="good">암기 완료<small>${SRS.nextLabel(prev, 'good')}</small></button>
      </div>`;
    $$('[data-rate]', box).forEach((b) => b.addEventListener('click', () => this.rate(b.dataset.rate)));
  },

  /** 평가 처리: 기록 저장 → 대기열 갱신 → 다음 카드 */
  rate(rating) {
    if (!this.revealed) return;
    const s = App.session;
    const id = s.queue.shift();
    const { day, firstToday } = Store.recordRating(id, rating);
    if (rating === 'again') s.queue.splice(Math.min(AGAIN_REINSERT_GAP, s.queue.length), 0, id);
    s.done += 1;
    if (firstToday && day.words.length === Store.settings.dailyGoal) UI.toast('🎉 오늘의 학습 목표를 달성했어요!', 3000);
    this.render(this.el);
  },

  renderDone(el, s) {
    const today = Store.day(dateKey(), false);
    const studied = today ? today.words.length : 0;
    const newLeft = App.words.filter((w) => !Store.data.progress[w.id]).length;
    const favCount = Object.keys(Store.data.favorites).filter((id) => App.byId.has(id)).length;
    const wrongCount = Object.keys(Store.data.wrong).filter((id) => App.byId.has(id)).length;
    const buttons = [];
    let title, desc;
    if (s.mode === 'custom') {
      title = `${escapeHTML(s.label)} 완료`;
      desc = `${s.done}장의 카드를 학습했어요.`;
      buttons.push('<button class="btn btn-primary" data-act="daily">오늘의 학습으로 돌아가기</button>');
    } else {
      title = studied ? '오늘의 학습 완료!' : '지금은 복습할 카드가 없어요';
      desc = studied
        ? `오늘 ${studied}개 단어를 학습했어요. 복습할 카드는 정해진 날짜에 다시 나타나요.`
        : (newLeft ? '새 단어로 학습을 시작해 보세요.' : '모든 단어를 학습했어요. 복습 날짜가 되면 카드가 다시 나타나요.');
      if (newLeft) buttons.push(`<button class="btn btn-primary" data-act="more">새 단어 ${Math.min(Math.max(Store.settings.newPerDay, 5), newLeft)}개 더 학습</button>`);
    }
    if (favCount) buttons.push(`<button class="btn" data-act="fav">즐겨찾기 ${favCount}개 복습</button>`);
    if (wrongCount) buttons.push(`<button class="btn" data-act="wrong">오답 단어 ${wrongCount}개 복습</button>`);
    buttons.push('<a class="btn" href="#/quiz">퀴즈 풀기</a>');

    el.innerHTML = `
      <div class="panel done-card">
        <div class="big" aria-hidden="true">${s.mode === 'custom' || studied ? '🎉' : '🌿'}</div>
        <h2>${title}</h2>
        <p>${desc}</p>
        <div class="btn-row">${buttons.join('')}</div>
      </div>`;

    el.querySelector('.btn-row').addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'daily') { App.session = null; this.render(el); }
      if (act === 'more') {
        const d = Store.day();
        d.extraNew += Math.max(Store.settings.newPerDay, 5);
        Store.save();
        App.session = null;
        this.render(el);
      }
      if (act === 'fav') App.startCustomSession(Object.keys(Store.data.favorites), '즐겨찾기 복습');
      if (act === 'wrong') App.startCustomSession(Object.keys(Store.data.wrong), '오답 단어 복습');
    });
  },

  onKey(e) {
    const card = $('#card', this.el);
    if (!card) return;
    const k = e.key.toLowerCase();
    if (k === ' ' || k === 'enter') {
      e.preventDefault();
      if (!this.revealed || k === ' ') this.flip();
    } else if (this.revealed && ['1', '2', '3'].includes(k)) {
      this.rate(['again', 'hard', 'good'][Number(k) - 1]);
    } else if (k === 'p') {
      const w = App.byId.get(App.session.queue[0]);
      Speech.speak(w.reading, $('.card-front [data-speak]', card));
    } else if (k === 'f') {
      $('[data-fav]', card).click();
    }
  }
};

/* ===== 단어장 ===== */
Views.words = {
  title: '단어장',
  el: null,
  filter: { q: '', pos: 'all', fav: false },

  render(el) {
    this.el = el;
    const f = this.filter;
    const counts = {};
    App.words.forEach((w) => { counts[w.pos] = (counts[w.pos] || 0) + 1; });
    const posKeys = Object.keys(App.posLabels).filter((k) => counts[k]);
    const favCount = Object.keys(Store.data.favorites).filter((id) => App.byId.has(id)).length;

    el.innerHTML = `
      <h1 class="view-title">단어장</h1>
      <p class="view-sub">N1 단어 ${App.words.length}개 · 품사별로 보거나 검색할 수 있어요</p>
      <div class="search-box">
        ${Icons.search}
        <input class="input" id="wordSearch" type="search" placeholder="일본어, 히라가나, 한국어 뜻으로 검색" value="${escapeHTML(f.q)}"
          autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="search" aria-label="단어 검색">
      </div>
      <div class="chip-row" id="chips" role="toolbar" aria-label="필터">
        <button class="chip${f.pos === 'all' && !f.fav ? ' active' : ''}" data-pos="all">전체 ${App.words.length}</button>
        ${posKeys.map((k) => `<button class="chip${f.pos === k ? ' active' : ''}" data-pos="${k}">${escapeHTML(App.posLabels[k])} ${counts[k]}</button>`).join('')}
        <button class="chip${f.fav ? ' active' : ''}" data-fav-filter>${Icons.star} 즐겨찾기 <span id="favCount">${favCount}</span></button>
      </div>
      <div class="list-toolbar">
        <span id="wordCount"></span>
        <button class="btn btn-sm" id="studyList">이 목록 학습하기</button>
      </div>
      <ul class="word-list" id="wordList"></ul>`;

    const search = $('#wordSearch', el);
    search.addEventListener('input', () => { f.q = search.value; this.renderList(); });

    $('#chips', el).addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      if (chip.hasAttribute('data-fav-filter')) f.fav = !f.fav;
      else { f.pos = chip.dataset.pos; if (f.pos === 'all') f.fav = false; }
      $$('.chip', el).forEach((c) => {
        const on = c.hasAttribute('data-fav-filter') ? f.fav : (c.dataset.pos === f.pos && !(c.dataset.pos === 'all' && f.fav));
        c.classList.toggle('active', on);
      });
      this.renderList();
    });

    $('#studyList', el).addEventListener('click', () => {
      const ids = this.filtered().map((w) => w.id);
      App.startCustomSession(ids, f.fav ? '즐겨찾기 학습' : '단어장 학습');
    });

    const list = $('#wordList', el);
    list.addEventListener('click', (e) => {
      if (e.target.closest('[data-speak], [data-fav]')) return;
      const row = e.target.closest('.word-row');
      if (row) App.showWord(row.dataset.id);
    });
    this.renderList();
  },

  filtered() {
    const f = this.filter;
    const fav = Store.data.favorites;
    return App.words.filter((w) =>
      (f.pos === 'all' || w.pos === f.pos) && (!f.fav || fav[w.id]) && matchesQuery(w, f.q));
  },

  renderList() {
    const items = this.filtered();
    const list = $('#wordList', this.el);
    $('#wordCount', this.el).textContent = `${items.length}개`;
    $('#studyList', this.el).disabled = items.length === 0;
    if (!items.length) {
      list.innerHTML = `<li>${this.filter.fav && !this.filter.q
        ? emptyState('☆', '즐겨찾기한 단어가 없어요', '카드나 목록의 ☆ 버튼을 눌러 추가해 보세요.')
        : emptyState('🔍', '검색 결과가 없어요', '다른 검색어나 품사를 선택해 보세요.')}</li>`;
      return;
    }
    const progress = Store.data.progress;
    list.innerHTML = items.map((w) => {
      const st = SRS.status(progress[w.id]);
      const dot = st === 'learning' ? 'learning' : (st === 'known' || st === 'longterm') ? 'known' : '';
      return `<li class="word-row" data-id="${w.id}" tabindex="0">
          <span class="status-dot ${dot}" title="${STATUS_LABELS[st]}"></span>
          <div class="word-row-main">
            <div class="word-row-top"><span class="word-row-word" lang="ja">${escapeHTML(w.word)}</span><span class="word-row-reading" lang="ja">${escapeHTML(w.reading)}</span></div>
            <div class="word-row-meaning">${escapeHTML(App.posLabel(w.pos))} · ${escapeHTML(w.meanings.join(', '))}</div>
          </div>
          <div class="word-row-actions">${speakBtn(w.reading)}${starBtn(w.id)}</div>
        </li>`;
    }).join('');
  },

  onFavChange() {
    const c = $('#favCount', this.el);
    if (c) c.textContent = Object.keys(Store.data.favorites).filter((id) => App.byId.has(id)).length;
    if (this.filter.fav) this.renderList();
  },

  onKey(e) {
    const row = e.target.closest && e.target.closest('.word-row');
    if (row && e.key === 'Enter') App.showWord(row.dataset.id);
    if (e.key === '/') { e.preventDefault(); $('#wordSearch', this.el).focus(); }
  }
};

/* ===== 퀴즈 ===== */
Views.quiz = {
  title: '퀴즈',
  el: null,

  render(el) {
    this.el = el;
    const q = App.quiz;
    if (!q) return this.renderSetup(el);
    if (q.finished) return this.renderResult(el);
    return this.renderQuestion(el);
  },

  renderSetup(el) {
    const prefs = Store.settings.quiz;
    const sizes = Object.fromEntries(Object.keys(QUIZ_SCOPES).map((k) => [k, App.scopePool(k).length]));
    if (!sizes[prefs.scope]) prefs.scope = 'all';
    const seg = (key, options) => `<div class="segmented" data-key="${key}" role="radiogroup">${options.map(([v, label, disabled]) =>
      `<button type="button" role="radio" data-value="${v}" aria-checked="${String(prefs[key]) === String(v)}" class="${String(prefs[key]) === String(v) ? 'active' : ''}" ${disabled ? 'disabled' : ''}>${label}</button>`).join('')}</div>`;

    el.innerHTML = `
      <h1 class="view-title">퀴즈</h1>
      <p class="view-sub">문제와 보기 순서는 매번 무작위로 바뀌어요. 틀린 단어는 오답노트에 자동 저장돼요.</p>
      <div class="panel quiz-setup">
        <div class="field"><span class="field-label">문제 유형</span>
          ${seg('type', Object.entries(QUIZ_TYPES).map(([k, t]) => [k, t.label]))}</div>
        <div class="field"><span class="field-label">답변 방식</span>
          ${seg('mode', [['choice', '4지선다'], ['input', '직접 입력']])}</div>
        <div class="field"><span class="field-label">출제 범위</span>
          ${seg('scope', Object.entries(QUIZ_SCOPES).map(([k, label]) => [k, `${label}<br><small>${sizes[k]}개</small>`, !sizes[k]]))}</div>
        <div class="field"><span class="field-label">문제 수</span>
          ${seg('count', [[10, '10문제'], [20, '20문제'], [30, '30문제']])}</div>
        <button class="btn btn-primary btn-block" id="startQuiz">퀴즈 시작</button>
      </div>`;

    $$('.segmented', el).forEach((box) => box.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      const key = box.dataset.key;
      prefs[key] = key === 'count' ? Number(b.dataset.value) : b.dataset.value;
      Store.save();
      $$('button', box).forEach((x) => { const on = x === b; x.classList.toggle('active', on); x.setAttribute('aria-checked', String(on)); });
    }));
    $('#startQuiz', el).addEventListener('click', () => { if (App.startQuiz()) this.render(el); });
  },

  renderQuestion(el) {
    const q = App.quiz;
    const item = q.questions[q.index];
    const w = App.byId.get(item.wordId);
    const t = QUIZ_TYPES[q.type];
    const total = q.questions.length;
    const jpChoices = q.type !== 'meaning';

    let main;
    if (q.type === 'word') {
      main = `<div class="question-main">${escapeHTML(w.meanings.join(', '))}</div><div class="question-sub">${posTag(w)}</div>`;
    } else {
      main = `<div class="question-main jp"><span lang="ja">${escapeHTML(w.word)}</span>${q.type === 'meaning' ? speakBtn(w.reading) : ''}</div>`;
    }

    let answerArea;
    if (q.mode === 'choice') {
      answerArea = `<div class="option-grid${jpChoices ? ' two' : ''}" id="choices">${item.choices.map((c, i) =>
        `<button type="button" class="choice${jpChoices ? ' jp-choice' : ''}" data-i="${i}"${jpChoices ? ' lang="ja"' : ''}><span class="num">${i + 1}</span><span>${escapeHTML(c.text)}</span></button>`).join('')}</div>`;
    } else {
      answerArea = `<form class="answer-form" id="answerForm" autocomplete="off">
          <input class="input" id="answerInput" type="text" placeholder="${t.placeholder}" lang="${q.type === 'meaning' ? 'ko' : 'ja'}"
            autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-label="정답 입력">
          <div class="btn-row">
            <button type="button" class="btn" id="giveUp">모르겠어요</button>
            <button type="submit" class="btn btn-primary">확인</button>
          </div>
        </form>`;
    }

    el.innerHTML = `
      <div class="quiz-head">
        <span>${t.label} · ${q.mode === 'choice' ? '4지선다' : '직접 입력'}</span>
        <span><strong>${q.index + 1}</strong> / ${total} <button class="btn btn-ghost btn-sm" id="quitQuiz">그만두기</button></span>
      </div>
      <div class="quiz-progress" aria-hidden="true"><div style="width:${(q.index / total) * 100}%"></div></div>
      <div class="panel question-card">
        <div class="question-label">${t.prompt}</div>
        ${main}
      </div>
      ${answerArea}
      <div id="feedback"></div>`;

    $('#quitQuiz', el).addEventListener('click', () => {
      const answered = q.questions.filter((x) => x.result).length;
      if (answered && !confirm('퀴즈를 그만둘까요? 지금까지 푼 결과는 기록에 남아요.')) return;
      App.quiz = null;
      this.render(el);
    });

    if (q.mode === 'choice') {
      $('#choices', el).addEventListener('click', (e) => {
        const b = e.target.closest('.choice');
        if (b) this.answer({ index: Number(b.dataset.i) });
      });
    } else {
      const input = $('#answerInput', el);
      $('#answerForm', el).addEventListener('submit', (e) => {
        e.preventDefault();
        if (item.result) return this.next();
        if (!input.value.trim()) { UI.toast('답을 입력해 주세요.'); input.focus(); return; }
        this.answer({ text: input.value });
      });
      $('#giveUp', el).addEventListener('click', () => this.answer({ text: '', giveUp: true }));
      if (!item.result && matchMedia('(hover: hover)').matches) input.focus({ preventScroll: true });
    }

    if (item.result) this.showAnswered(item, w); // 다른 탭에 갔다가 돌아온 경우 답한 상태 복원
  },

  /** 답 제출: 채점 → 기록 → 해설 표시 */
  answer({ index, text, giveUp }) {
    const q = App.quiz;
    const item = q.questions[q.index];
    if (item.result) return;
    const w = App.byId.get(item.wordId);
    if (q.mode === 'choice') {
      const c = item.choices[index];
      if (!c) return;
      item.result = { correct: c.correct, userText: c.text, chosenIndex: index, chosenWordId: c.wordId };
    } else {
      const ok = !giveUp && checkAnswer(q.type, text, w);
      item.result = { correct: ok, userText: giveUp ? '' : text.trim(), giveUp: !!giveUp };
    }
    Store.recordQuiz(w.id, item.result.correct);
    this.showAnswered(item, w);
  },

  showAnswered(item, w) {
    const q = App.quiz;
    const r = item.result;
    const el = this.el;
    if (q.mode === 'choice') {
      $$('.choice', el).forEach((b, i) => {
        b.disabled = true;
        if (item.choices[i].correct) b.classList.add('correct');
        else if (i === r.chosenIndex) b.classList.add('wrong');
      });
    } else {
      const input = $('#answerInput', el);
      input.value = r.userText;
      input.disabled = true;
      input.classList.add(r.correct ? 'correct' : 'wrong');
      $('#giveUp', el).disabled = true;
      $('#answerForm button[type="submit"]', el).hidden = true;
    }
    $('#feedback', el).innerHTML = this.feedbackHTML(item, w);
    const nextBtn = $('#nextQ', el);
    nextBtn.addEventListener('click', () => this.next());
    nextBtn.focus({ preventScroll: true });
    nextBtn.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  },

  /** 정답/오답 해설 */
  feedbackHTML(item, w) {
    const q = App.quiz;
    const r = item.result;
    const jp = q.type !== 'meaning';
    const correctText = q.type === 'meaning' ? w.meanings.join(' / ')
      : q.type === 'word' ? `${w.word} (${readingsOf(w).join(' / ')})`
      : readingsOf(w).join(' / ');

    let lines = '';
    if (!r.correct) {
      lines += `<p>정답: <strong${jp ? ' lang="ja"' : ''}>${escapeHTML(correctText)}</strong></p>`;
      lines += `<p>내 답: ${r.giveUp ? '모르겠어요' : `<span${jp ? ' lang="ja"' : ''}>${escapeHTML(r.userText)}</span>`}</p>`;
    } else if (q.mode === 'input' && q.type === 'meaning') {
      lines += `<p>인정되는 답: ${escapeHTML(w.meanings.join(' / '))}</p>`;
    }

    // 4지선다에서 고른 오답 보기에 대한 설명
    let explain = '';
    if (!r.correct && r.chosenWordId && App.byId.has(r.chosenWordId)) {
      const d = App.byId.get(r.chosenWordId);
      const dw = `<span lang="ja">「${escapeHTML(d.word)}」(${escapeHTML(d.reading)})</span>`;
      if (q.type === 'meaning') explain = `선택한 「${escapeHTML(r.userText)}」는 ${dw}의 뜻이에요.`;
      else if (q.type === 'word') explain = `선택한 ${dw}는 '${escapeHTML(d.meanings.join(', '))}'라는 뜻이에요.`;
      else explain = `<span lang="ja">「${escapeHTML(d.reading)}」</span>로 읽는 단어는 <span lang="ja">「${escapeHTML(d.word)}」</span>(${escapeHTML(d.meanings.join(', '))})예요.`;
    } else if (!r.correct) {
      explain = '이 단어는 오답노트에 저장됐어요. 오답노트에서 다시 학습할 수 있어요.';
    }

    const last = q.index === q.questions.length - 1;
    return `
      <div class="feedback ${r.correct ? 'ok' : 'ng'}">
        <div class="feedback-title">${r.correct ? '✓ 정답이에요' : '✕ 틀렸어요'}</div>
        ${lines}
        <div class="feedback-word" style="margin-top:10px">
          <span class="w" lang="ja">${escapeHTML(w.word)}</span><span class="r" lang="ja">${readingHTML(w)}</span>${posTag(w)}${speakBtn(w.reading)}
        </div>
        <p><strong style="color:var(--text)">${escapeHTML(w.meanings.join(', '))}</strong></p>
        ${w.note ? `<p>💡 ${escapeHTML(w.note)}</p>` : ''}
        ${exampleBlock(w)}
        ${explain ? `<div class="explain">${explain}</div>` : ''}
      </div>
      <button class="btn btn-primary btn-block" id="nextQ" style="margin-top:14px">${last ? '결과 보기' : '다음 문제'} →</button>`;
  },

  next() {
    const q = App.quiz;
    if (!q || !q.questions[q.index].result) return;
    q.index += 1;
    if (q.index >= q.questions.length) q.finished = true;
    this.render(this.el);
    window.scrollTo(0, 0);
  },

  renderResult(el) {
    const q = App.quiz;
    const total = q.questions.length;
    const correct = q.questions.filter((x) => x.result && x.result.correct).length;
    const wrongIds = q.questions.filter((x) => x.result && !x.result.correct).map((x) => x.wordId);
    const pct = Math.round((correct / total) * 100);
    const msg = pct === 100 ? '완벽해요! 🎉' : pct >= 80 ? '아주 좋아요!' : pct >= 50 ? '조금만 더 힘내요!' : '오답노트로 복습해 봐요.';

    el.innerHTML = `
      <div class="panel result-score">
        <div class="pct">${pct}%</div>
        <div class="sub">${total}문제 중 ${correct}문제 정답 · ${msg}</div>
      </div>
      <div class="btn-row" style="margin:16px 0">
        ${wrongIds.length ? '<button class="btn btn-primary" id="retryWrong">틀린 문제 다시 풀기</button>' : ''}
        <button class="btn${wrongIds.length ? '' : ' btn-primary'}" id="retryAll">새 퀴즈</button>
        <button class="btn" id="toSetup">설정 변경</button>
      </div>
      <h2 class="section-title">문제별 결과</h2>
      <ul class="result-list">${q.questions.map((x) => {
        const w = App.byId.get(x.wordId);
        const ok = x.result && x.result.correct;
        return `<li class="result-item ${ok ? 'ok' : 'ng'}" data-id="${w.id}" style="cursor:pointer">
            <span class="mark">${ok ? '○' : '✕'}</span>
            <span class="w" lang="ja">${escapeHTML(w.word)}</span>
            <span lang="ja" style="color:var(--text-2)">${escapeHTML(w.reading)}</span>
            <span class="m">${escapeHTML(w.meanings.join(', '))}</span>
          </li>`;
      }).join('')}</ul>`;

    const again = (ids) => { if (App.startQuiz(ids ? { ids, type: q.type, mode: q.mode } : {})) this.render(el); };
    if (wrongIds.length) $('#retryWrong', el).addEventListener('click', () => again(wrongIds));
    $('#retryAll', el).addEventListener('click', () => again(null));
    $('#toSetup', el).addEventListener('click', () => { App.quiz = null; this.render(el); });
    $('.result-list', el).addEventListener('click', (e) => {
      const li = e.target.closest('[data-id]');
      if (li) App.showWord(li.dataset.id);
    });
  },

  onKey(e) {
    const q = App.quiz;
    if (!q || q.finished) return;
    const item = q.questions[q.index];
    if (item.result && e.key === 'Enter') { e.preventDefault(); this.next(); return; }
    if (!item.result && q.mode === 'choice' && /^[1-4]$/.test(e.key)) this.answer({ index: Number(e.key) - 1 });
  }
};

/* ===== 오답노트 ===== */
Views.wrong = {
  title: '오답노트',
  sort: 'count',

  render(el) {
    const entries = Object.entries(Store.data.wrong).filter(([id]) => App.byId.has(id));
    if (!entries.length) {
      el.innerHTML = `<h1 class="view-title">오답노트</h1>
        ${emptyState('📒', '아직 틀린 단어가 없어요', '퀴즈에서 틀린 단어가 여기에 자동으로 저장돼요.', '<a class="btn btn-primary" href="#/quiz">퀴즈 풀러 가기</a>')}`;
      return;
    }
    entries.sort((a, b) => this.sort === 'count'
      ? (b[1].count - a[1].count) || (b[1].lastAt - a[1].lastAt)
      : b[1].lastAt - a[1].lastAt);

    el.innerHTML = `
      <h1 class="view-title">오답노트</h1>
      <p class="view-sub">퀴즈에서 틀린 단어가 자동으로 저장돼요. ${WRONG_CLEARED_STREAK}번 연속으로 맞히면 '극복'으로 표시돼요.</p>
      <div class="btn-row">
        <button class="btn btn-primary" id="studyWrong">오답 카드 학습</button>
        <button class="btn" id="quizWrong">오답만 퀴즈</button>
      </div>
      <div class="list-toolbar">
        <span>총 ${entries.length}개</span>
        <div class="chip-row">
          <button class="chip${this.sort === 'count' ? ' active' : ''}" data-sort="count">오답 많은 순</button>
          <button class="chip${this.sort === 'recent' ? ' active' : ''}" data-sort="recent">최근 순</button>
        </div>
      </div>
      <ul class="word-list" id="wrongList">${entries.map(([id, info]) => {
        const w = App.byId.get(id);
        const last = info.lastAt ? formatKey(dateKey(new Date(info.lastAt))) : '-';
        const streak = info.streak || 0;
        const streakText = streak >= WRONG_CLEARED_STREAK ? ' · <b style="color:var(--good)">극복 ✓</b>' : streak ? ` · 연속 정답 ${streak}` : '';
        return `<li class="word-row" data-id="${id}" tabindex="0">
            <span class="count-badge" title="오답 횟수">${info.count}회</span>
            <div class="word-row-main">
              <div class="word-row-top"><span class="word-row-word" lang="ja">${escapeHTML(w.word)}</span><span class="word-row-reading" lang="ja">${escapeHTML(w.reading)}</span></div>
              <div class="word-row-meaning">${escapeHTML(w.meanings.join(', '))}</div>
              <div class="wrong-sub">마지막 오답 ${last}${streakText}</div>
            </div>
            <div class="word-row-actions">${speakBtn(w.reading)}<button class="icon-btn" data-remove="${id}" aria-label="오답노트에서 삭제" title="삭제">${Icons.x}</button></div>
          </li>`;
      }).join('')}</ul>
      <button class="btn btn-ghost btn-danger btn-block" id="clearWrong" style="margin-top:12px">오답노트 비우기</button>`;

    $('#studyWrong', el).addEventListener('click', () => App.startCustomSession(entries.map(([id]) => id), '오답 단어 복습'));
    $('#quizWrong', el).addEventListener('click', () => {
      Store.settings.quiz.scope = 'wrong';
      Store.save();
      if (App.startQuiz()) location.hash = '#/quiz';
    });
    $$('[data-sort]', el).forEach((b) => b.addEventListener('click', () => { this.sort = b.dataset.sort; this.render(el); }));
    $('#wrongList', el).addEventListener('click', (e) => {
      if (e.target.closest('[data-speak]')) return;
      const rm = e.target.closest('[data-remove]');
      if (rm) {
        Store.removeWrong(rm.dataset.remove);
        UI.toast('오답노트에서 삭제했어요.', 1500);
        this.render(el);
        return;
      }
      const row = e.target.closest('.word-row');
      if (row) App.showWord(row.dataset.id);
    });
    $('#clearWrong', el).addEventListener('click', () => {
      if (!confirm('오답노트를 모두 비울까요?')) return;
      Store.clearWrong();
      this.render(el);
    });
  },

  onKey(e) {
    const row = e.target.closest && e.target.closest('.word-row');
    if (row && e.key === 'Enter') App.showWord(row.dataset.id);
  }
};

/* ===== 학습 통계 ===== */
Views.stats = {
  title: '학습 통계',

  render(el) {
    const today = dateKey();
    const data = Store.data;
    const s = Store.settings;
    const d = Store.day(today, false);
    const todayCount = d ? d.words.length : 0;
    const total = App.words.length;
    const progress = data.progress;
    const dist = { new: 0, learning: 0, known: 0, longterm: 0 };
    App.words.forEach((w) => { dist[SRS.status(progress[w.id])] += 1; });
    const memorized = dist.known + dist.longterm;
    const qt = data.quizTotals;
    const acc = qt.total ? Math.round((qt.correct / qt.total) * 100) : null;
    const streak = StatsCalc.streak(data.daily, today);
    const longest = StatsCalc.longest(data.daily);
    const days = StatsCalc.lastDays(data.daily, today, 14);
    const maxV = Math.max(s.dailyGoal, ...days.map((x) => x.studied), 1);
    const goalPct = (s.dailyGoal / maxV) * 100;
    const logs = Object.keys(data.daily).filter((k) => StatsCalc.isActive(data.daily[k])).sort().reverse().slice(0, 30);
    const pct = (n) => (total ? (n / total) * 100 : 0);

    el.innerHTML = `
      <h1 class="view-title">학습 통계</h1>
      <p class="view-sub">${formatKey(today, true)} 기준</p>

      <div class="stat-grid">
        <div class="stat-tile">
          <div class="stat-label">오늘 학습한 단어</div>
          <div class="stat-value">${todayCount}<small>/ ${s.dailyGoal}</small></div>
          <div class="meter"><div style="width:${Math.min(100, (todayCount / s.dailyGoal) * 100)}%;${todayCount >= s.dailyGoal ? 'background:var(--good)' : ''}"></div></div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">암기 완료 단어</div>
          <div class="stat-value">${memorized}<small>/ ${total}</small></div>
          <div class="meter"><div style="width:${pct(memorized)}%"></div></div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">퀴즈 정답률</div>
          <div class="stat-value">${acc === null ? '-' : acc}<small>${acc === null ? '' : '%'}</small></div>
          <div class="stat-foot">${qt.total ? `누적 ${qt.correct}/${qt.total}` : '아직 푼 퀴즈가 없어요'}${d && d.quizTotal ? ` · 오늘 ${d.quizCorrect}/${d.quizTotal}` : ''}</div>
        </div>
        <div class="stat-tile">
          <div class="stat-label">연속 학습</div>
          <div class="stat-value">${streak}<small>일</small>${streak >= 3 ? ' 🔥' : ''}</div>
          <div class="stat-foot">최장 ${longest}일</div>
        </div>
      </div>

      <h2 class="section-title">최근 14일 학습량</h2>
      <div class="panel">
        <div class="chart" role="img" aria-label="최근 14일 일별 학습 단어 수 막대 그래프">
          <div class="chart-goal" style="bottom:${goalPct}%"><span>목표 ${s.dailyGoal}</span></div>
          ${days.map((x) => `<div class="bar${x.key === today ? ' today' : ''}" title="${formatKey(x.key, true)} · ${x.studied}개">
              <div class="bar-fill${x.studied === 0 ? ' zero' : x.studied >= s.dailyGoal ? ' met' : ''}" style="height:${x.studied ? Math.max(3, (x.studied / maxV) * 100) : 2}%"></div>
            </div>`).join('')}
        </div>
        <div class="chart-labels">${days.map((x) => `<span class="${x.key === today ? 'today' : ''}">${parseKey(x.key).getDate()}</span>`).join('')}</div>
      </div>

      <h2 class="section-title">단어 상태</h2>
      <div class="panel">
        <div class="dist-bar" role="img" aria-label="단어 상태 분포">
          <div style="width:${pct(dist.longterm)}%;background:var(--good)"></div>
          <div style="width:${pct(dist.known)}%;background:var(--accent)"></div>
          <div style="width:${pct(dist.learning)}%;background:var(--warn)"></div>
        </div>
        <div class="legend">
          <span><i style="background:var(--good)"></i>장기 기억 ${dist.longterm}</span>
          <span><i style="background:var(--accent)"></i>암기 완료 ${dist.known}</span>
          <span><i style="background:var(--warn)"></i>학습 중 ${dist.learning}</span>
          <span><i style="background:var(--surface-2);border:1px solid var(--border)"></i>새 단어 ${dist.new}</span>
        </div>
        <p class="help" style="margin-top:10px">'암기 완료'는 마지막으로 ‘암기 완료’를 누른 단어, '장기 기억'은 복습 간격이 ${SRS_INTERVALS[LONG_TERM_STAGE]}일 이상으로 늘어난 단어예요.</p>
      </div>

      <h2 class="section-title">하루 학습 목표</h2>
      <div class="panel">
        <div class="field" style="margin-bottom:0">
          ${stepperHTML('dailyGoal', s.dailyGoal)}
          <p class="help">하루에 학습(카드 평가)할 단어 수예요. 상단 진행률에 반영돼요.</p>
        </div>
      </div>

      <h2 class="section-title">일별 학습 기록</h2>
      <div class="panel" style="padding:6px 14px">
        ${logs.length ? `<table class="log-table">
          <thead><tr><th>날짜</th><th>학습 단어</th><th>새 단어</th><th>퀴즈</th><th>정답률</th></tr></thead>
          <tbody>${logs.map((k) => {
            const x = Store.day(k);
            return `<tr><td>${formatKey(k, true)}</td><td>${x.words.length}</td><td>${x.newIds.length}</td><td>${x.quizTotal ? `${x.quizCorrect}/${x.quizTotal}` : '-'}</td><td>${x.quizTotal ? Math.round((x.quizCorrect / x.quizTotal) * 100) + '%' : '-'}</td></tr>`;
          }).join('')}</tbody></table>`
          : '<p class="help" style="padding:14px 0;text-align:center">아직 학습 기록이 없어요. 홈에서 카드 학습을 시작해 보세요.</p>'}
      </div>`;

    bindSteppers(el, () => { UI.toast('하루 목표를 저장했어요.', 1400); this.render(el); });
  }
};

/* ===== 설정 (시트) ===== */
const Settings = {
  open() {
    const s = Store.settings;
    const v = Speech.statusInfo();
    const seg = (key, options) => `<div class="segmented" data-set="${key}">${options.map(([val, label]) =>
      `<button type="button" data-value="${val}" class="${String(s[key]) === String(val) ? 'active' : ''}">${label}</button>`).join('')}</div>`;

    UI.openSheet('설정', `
      <div class="settings-group">
        <h3>화면</h3>
        ${seg('theme', [['system', '시스템'], ['light', '라이트'], ['dark', '다크']])}
      </div>
      <div class="settings-group">
        <h3>학습</h3>
        <div class="field"><span class="field-label">하루 학습 목표 (단어)</span>${stepperHTML('dailyGoal', s.dailyGoal)}</div>
        <div class="field"><span class="field-label">하루 새 단어 수</span>${stepperHTML('newPerDay', s.newPerDay)}
          <p class="help">복습할 카드를 먼저 보여 주고, 그다음 새 단어를 이 수만큼 보여 줘요.</p></div>
      </div>
      <div class="settings-group">
        <h3>발음</h3>
        <div class="voice-status ${v.cls}">${escapeHTML(v.text)}</div>
        <div class="field" style="margin-top:14px"><span class="field-label">읽기 속도</span>
          ${seg('speechRate', [[0.7, '느리게'], [0.9, '보통'], [1.1, '빠르게']])}</div>
        <button type="button" class="btn btn-block" data-speak="日本語の発音を確認しています。">${Icons.speaker} 발음 테스트</button>
      </div>
      <div class="settings-group">
        <h3>데이터</h3>
        <p class="help" style="margin-bottom:12px">학습 기록은 이 기기의 브라우저에만 저장돼요. 다른 기기로 옮기려면 내보낸 파일을 그 기기에서 가져오세요.</p>
        <div class="btn-row">
          <button type="button" class="btn" id="exportBtn">기록 내보내기</button>
          <button type="button" class="btn" id="importBtn">기록 가져오기</button>
        </div>
        <input type="file" id="importFile" accept="application/json,.json" hidden>
        <button type="button" class="btn btn-ghost btn-danger btn-block" id="resetBtn" style="margin-top:8px">학습 기록 초기화</button>
      </div>
      <p class="help" style="text-align:center">N1 Vocabulary v${APP_VERSION} · 단어 ${App.words.length}개</p>`,
    (root) => {
      $$('[data-set]', root).forEach((box) => box.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        const key = box.dataset.set;
        s[key] = key === 'speechRate' ? Number(b.dataset.value) : b.dataset.value;
        Store.save();
        $$('button', box).forEach((x) => x.classList.toggle('active', x === b));
        if (key === 'theme') Theme.apply();
      }));
      bindSteppers(root, (key) => {
        if (key === 'newPerDay' && App.session && App.session.mode === 'daily') App.session = null;
        if (App.route === 'home' || App.route === 'stats') App.rerender();
      });
      $('#exportBtn', root).addEventListener('click', () => this.exportData());
      $('#importBtn', root).addEventListener('click', () => $('#importFile', root).click());
      $('#importFile', root).addEventListener('change', (e) => { if (e.target.files[0]) this.importData(e.target.files[0]); });
      $('#resetBtn', root).addEventListener('click', () => this.reset());
    });
  },

  exportData() {
    const payload = { app: 'n1-vocabulary', version: APP_VERSION, exportedAt: new Date().toISOString(), data: Store.data };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `n1-vocabulary-backup-${dateKey()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    UI.toast('학습 기록 파일을 저장했어요.');
  },

  async importData(file) {
    let json;
    try { json = JSON.parse(await file.text()); } catch (e) { UI.toast('JSON 파일을 읽지 못했어요.'); return; }
    const data = json && json.app === 'n1-vocabulary' ? json.data : json;
    if (!data || typeof data !== 'object' || typeof data.progress !== 'object') { UI.toast('N1 Vocabulary 백업 파일이 아니에요.'); return; }
    if (!confirm('현재 학습 기록을 백업 파일의 내용으로 바꿀까요?')) return;
    Store.replace(data);
    App.afterDataReset();
    UI.toast('학습 기록을 가져왔어요.');
  },

  reset() {
    if (!confirm('모든 학습 기록(진도·즐겨찾기·오답·통계)을 삭제할까요? 되돌릴 수 없어요.')) return;
    const fresh = createDefaultData();
    fresh.settings = Store.settings; // 화면·학습 설정은 유지
    Store.replace(fresh);
    App.afterDataReset();
    UI.toast('학습 기록을 초기화했어요.');
  }
};

/* ---------- ⑪ App: 초기화와 라우터 ---------- */
const App = {
  words: [],
  byId: new Map(),
  posLabels: Object.assign({}, DEFAULT_POS_LABELS),
  kanji: {},       // 한자 풀이 데이터 (kanji.json) — 없어도 앱은 정상 동작
  wordKr: {},      // 단어 단위 한국 한자 표기 예외
  route: 'home',
  session: null,   // 현재 카드 학습 세션
  quiz: null,      // 현재 퀴즈 진행 상태

  async start() {
    Store.init(new LocalStorageAdapter(STORAGE_KEY));
    Theme.init();
    Speech.init();
    this.bindGlobal();
    try {
      await this.loadWords();
      await this.loadKanji();
    } catch (err) {
      console.error(err);
      this.renderLoadError(err);
      return;
    }
    Store.onChange(() => UI.updateHeader());
    window.addEventListener('hashchange', () => this.render());
    this.render();
  },

  /** words.json 불러오기 (단어 추가는 이 파일만 수정하면 됨) */
  async loadWords() {
    const res = await fetch('words.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`words.json을 불러오지 못했어요 (HTTP ${res.status})`);
    const json = await res.json();
    const list = (json.words || []).filter((w) =>
      w && w.id && w.word && w.reading && Array.isArray(w.meanings) && w.meanings.length && w.pos);
    if (!list.length) throw new Error('words.json에 단어가 없어요.');
    this.words = list;
    this.byId = new Map(list.map((w) => [w.id, w]));
    if (json.posLabels) Object.assign(this.posLabels, json.posLabels);
  },

  /** kanji.json 불러오기. 실패해도 한자 풀이만 숨기고 나머지 기능은 그대로 쓸 수 있게 한다 */
  async loadKanji() {
    try {
      const res = await fetch('kanji.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      this.kanji = json.kanji && typeof json.kanji === 'object' ? json.kanji : {};
      this.wordKr = json.wordKr && typeof json.wordKr === 'object' ? json.wordKr : {};
    } catch (e) {
      console.warn('kanji.json을 불러오지 못해 한자 풀이를 표시하지 않습니다.', e);
    }
  },

  renderLoadError(err) {
    const isFile = location.protocol === 'file:';
    $('#view').innerHTML = `
      <div class="panel error-box">
        <h2 style="margin-top:0">단어 데이터를 불러오지 못했어요</h2>
        <p>${escapeHTML(err.message)}</p>
        ${isFile ? `<p>index.html 파일을 직접 열면 브라우저 보안 정책 때문에 <code>words.json</code>을 읽을 수 없어요.
          터미널에서 프로젝트 폴더로 이동한 뒤 <code>python3 -m http.server 8000</code>을 실행하고
          <code>http://localhost:8000</code>으로 접속해 주세요.</p>` : '<p>인터넷 연결을 확인한 뒤 새로고침해 주세요.</p>'}
        <button class="btn btn-primary" onclick="location.reload()">새로고침</button>
      </div>`;
  },

  posLabel(pos) { return this.posLabels[pos] || pos; },

  parseRoute() {
    const r = location.hash.replace(/^#\/?/, '').split('?')[0];
    return Views[r] ? r : 'home';
  },

  render() {
    const route = this.parseRoute();
    const changed = route !== this.route;
    this.route = route;
    UI.closeSheet();
    $('#view').classList.remove('is-study'); // 다른 화면으로 이동하면 카드 전용 레이아웃 해제
    Views[route].render($('#view'));
    $$('.tab').forEach((t) => {
      const on = t.dataset.route === route;
      t.classList.toggle('active', on);
      if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    document.title = route === 'home' ? 'N1 Vocabulary' : `${Views[route].title} · N1 Vocabulary`;
    if (changed) window.scrollTo(0, 0);
    UI.updateHeader();
  },
  /** 현재 화면만 다시 그림 (열려 있는 시트는 유지) */
  rerender() { Views[this.route].render($('#view')); UI.updateHeader(); },

  /** 오늘의 학습 세션: 날짜가 바뀌면 새로 만든다 */
  ensureSession() {
    const today = dateKey();
    const s = this.session;
    if (s && (s.mode === 'custom' || s.date === today)) return s;
    const d = Store.day(today, false);
    const { reviews, news } = SRS.buildQueue(
      this.words, Store.data.progress, today,
      Store.settings.newPerDay + (d ? d.extraNew : 0),
      d ? d.newIds.length : 0
    );
    this.session = { mode: 'daily', date: today, label: '오늘의 학습', queue: [...reviews, ...news], done: 0 };
    return this.session;
  },

  /** 특정 단어들만 카드로 학습 (오답·즐겨찾기·단어장 목록) */
  startCustomSession(ids, label) {
    const valid = [...new Set(ids)].filter((id) => this.byId.has(id));
    if (!valid.length) { UI.toast('학습할 단어가 없어요.'); return; }
    this.session = { mode: 'custom', label, queue: shuffle(valid), done: 0 };
    UI.closeSheet();
    if (this.route === 'home') this.rerender(); else location.hash = '#/home';
  },

  /** 퀴즈 출제 범위별 단어 목록 */
  scopePool(scope) {
    const d = Store.data;
    if (scope === 'studied') return this.words.filter((w) => d.progress[w.id]);
    if (scope === 'fav') return this.words.filter((w) => d.favorites[w.id]);
    if (scope === 'wrong') return this.words.filter((w) => d.wrong[w.id]);
    return this.words;
  },

  /** 퀴즈 시작. opts.ids가 있으면 그 단어들로만 출제 */
  startQuiz(opts = {}) {
    const prefs = Store.settings.quiz;
    const type = opts.type || prefs.type;
    const mode = opts.mode || prefs.mode;
    const pool = opts.ids ? opts.ids.map((id) => this.byId.get(id)).filter(Boolean) : this.scopePool(prefs.scope);
    const count = opts.ids ? pool.length : prefs.count;
    const questions = QuizEngine.makeQuestions(pool, this.words, { type, mode, count });
    if (!questions.length) { UI.toast('출제할 단어가 없어요.'); return false; }
    this.quiz = { type, mode, questions, index: 0, finished: false };
    return true;
  },

  /** 단어 상세 시트 */
  showWord(id) {
    const w = this.byId.get(id);
    if (!w) return;
    const p = Store.data.progress[id];
    const wrong = Store.data.wrong[id];
    const st = SRS.status(p);
    UI.openSheet('단어 상세', `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
        <div>
          <div class="detail-word" lang="ja">${escapeHTML(w.word)}</div>
          <div style="display:flex;align-items:center;gap:8px;margin-top:4px"><span class="detail-reading" lang="ja">${readingHTML(w)}</span>${speakBtn(w.reading)}</div>
        </div>
        ${starBtn(id)}
      </div>
      <div class="detail-meta">
        <span>${escapeHTML(this.posLabel(w.pos))}</span>
        <span>${STATUS_LABELS[st]}</span>
        ${p && p.due ? `<span>다음 복습 ${p.due <= dateKey() ? '오늘' : formatKey(p.due)}</span>` : ''}
        ${wrong ? `<span>오답 ${wrong.count}회</span>` : ''}
      </div>
      <div class="back-meaning">${escapeHTML(w.meanings.join(', '))}</div>
      ${w.note ? `<div class="back-note" style="margin-top:10px">💡 ${escapeHTML(w.note)}</div>` : ''}
      <div style="margin-top:16px">${exampleBlock(w)}</div>
      <div style="margin-top:16px">${kanjiPanelHTML(w)}</div>
      <button class="btn btn-primary btn-block" id="studyOne" style="margin-top:22px">이 단어 카드로 학습하기</button>`,
    (root) => {
      $('#studyOne', root).addEventListener('click', () => this.startCustomSession([id], `「${w.word}」 학습`));
    });
  },

  /** 기록을 가져오거나 초기화한 뒤 화면 상태 정리 */
  afterDataReset() {
    this.session = null;
    this.quiz = null;
    Theme.apply();
    UI.closeSheet();
    this.render();
  },

  /** 전역 이벤트: 발음·즐겨찾기 버튼(이벤트 위임), 시트, 키보드 */
  bindGlobal() {
    document.addEventListener('click', (e) => {
      const sp = e.target.closest('[data-speak]');
      if (sp) { e.preventDefault(); Speech.speak(sp.dataset.speak, sp); return; }
      const fv = e.target.closest('[data-fav]');
      if (fv) {
        e.preventDefault();
        const id = fv.dataset.fav;
        const on = Store.toggleFavorite(id);
        $$(`[data-fav="${CSS.escape(id)}"]`).forEach((b) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
        UI.toast(on ? '즐겨찾기에 추가했어요 ★' : '즐겨찾기에서 뺐어요', 1400);
        if (Views[this.route].onFavChange) Views[this.route].onFavChange(id);
      }
    });

    document.addEventListener('toggle', (e) => {
      const d = e.target;
      if (!d.classList || !d.classList.contains('kanji-panel')) return;
      if (Store.settings.kanjiOpen !== d.open) { Store.settings.kanjiOpen = d.open; Store.save(); }
      $$('.kanji-panel').forEach((x) => { if (x.open !== d.open) x.open = d.open; });
    }, true);

    $('#settingsBtn').addEventListener('click', () => Settings.open());
    $('#sheetClose').addEventListener('click', () => UI.closeSheet());
    $('#sheetBackdrop').addEventListener('click', (e) => { if (e.target.id === 'sheetBackdrop') UI.closeSheet(); });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && UI.isSheetOpen()) { UI.closeSheet(); return; }
      if (UI.isSheetOpen() || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const t = e.target;
      if (t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) return;
      if ((e.key === 'Enter' || e.key === ' ') && t.closest && t.closest('button, a, summary')) return; // 버튼·한자 풀이 접기 기본 동작 유지
      const view = Views[this.route];
      if (view && view.onKey) view.onKey(e);
    });

    // 앱을 켜 둔 채 자정이 지나면 날짜를 다시 반영
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.words.length && this.session && this.session.mode === 'daily' && this.session.date !== dateKey()) {
        this.session = null;
        if (this.route === 'home') this.rerender(); else UI.updateHeader();
      }
    });
  }
};

/* ---------- 시작 ---------- */
// 브라우저에서만 앱을 실행 (테스트 환경에서는 위의 순수 로직만 사용)
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  App.start();
}
