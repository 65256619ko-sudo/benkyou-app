"use strict";
/* 勉強アプリ（静的版）
   元のフルスタック版（Muse Space）のロジックを、サーバーなしで動くよう
   ブラウザ内（localStorage）に移植したもの。
   - 進捗はこのブラウザの localStorage に保存される（端末ごと）。
   - 「解説お願い」「この問題がおかしい」など、運用者への連絡機能は含まない。
*/

/* ================= ユーティリティ ================= */
const $ = (sel, el) => (el || document).querySelector(sel);
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function todayStr(d) {
  const t = d || new Date();
  const y = t.getFullYear();
  const m = String(t.getMonth() + 1).padStart(2, "0");
  const dd = String(t.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}
function shiftDate(date, days) {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return todayStr(dt);
}
function daysBetween(from, to) {
  const a = new Date(from + "T00:00:00");
  const b = new Date(to + "T00:00:00");
  return Math.round((b - a) / 86400000);
}
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function formatSource(source) {
  return /^P\d/.test(source) ? `教科書 ${source}` : source;
}
function formatElapsed(ms) {
  const sec = ms / 1000;
  return Number.isInteger(sec) ? `${sec}` : sec.toFixed(1);
}

/* ================= データ ================= */
const RAW = window.STUDY_DATA;
const VOCAB_DECK_IDS = new Set([1, 4]);
const VOCAB_DECK_NAMES = new Set(["英単語ターゲット1200（971〜1050）", "英コミュⅡ New Words"]);
const CIRCUITS_DECK_NAME = "電気回路";
const PRACTICE_DECK_NAME = "電気回路（演習）";
const FILL_IN_DECK_NAME = "英コミュⅡ 空所補充";
const SUBJECT_SET_EXCLUDED_DECK_IDS = new Set([3]);
const REVIEW_INTERVALS = [1, 3, 7, 14, 30, 60];
const WRITE_FAST_LIMIT_MS = 20000;

function isVocabDeck(deck) {
  return VOCAB_DECK_IDS.has(deck.id) || VOCAB_DECK_NAMES.has(deck.name);
}
function isCircuitsDeck(deck) {
  return deck.id === 2 || deck.name === CIRCUITS_DECK_NAME;
}
function isPracticeDeck(deck) {
  return deck.id === 3 || deck.name === PRACTICE_DECK_NAME;
}
function isFillInDeck(deck) {
  return deck.name === FILL_IN_DECK_NAME;
}
function hintCount(deck) {
  return deck.items.filter((w) => w.hint).length;
}
function isProblemDeck(deck) {
  return hintCount(deck) > 0;
}

/* ---- ユーザー追加デッキ（localStorage） ---- */
const USER_DECKS_KEY = "benkyou-user-decks-v1";
function loadUserDecks() {
  try {
    const v = JSON.parse(localStorage.getItem(USER_DECKS_KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function saveUserDecks() {
  try {
    localStorage.setItem(USER_DECKS_KEY, JSON.stringify(userDecks));
  } catch {}
}
let userDecks = loadUserDecks();

function allDecks() {
  const base = RAW.decks.map((d) => ({ ...d, builtin: true }));
  return [...base, ...userDecks.map((d) => ({ ...d, builtin: false }))];
}
function getDeck(deckId) {
  return allDecks().find((d) => String(d.id) === String(deckId)) || null;
}

/* ================= 進捗ストア（localStorage） ================= */
const STORE_KEY = "benkyou-progress-v1";
function emptyStore() {
  return { v: 1, prog: {}, activity: {}, laps: {}, log: [] };
}
function loadStore() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (v && v.v === 1 && v.prog && v.activity) return { ...emptyStore(), ...v };
  } catch {}
  return emptyStore();
}
let store = loadStore();
function saveStore() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {}
}
function progOf(wordId) {
  return store.prog[String(wordId)] || null;
}
function lapOf(deckId) {
  return store.laps[String(deckId)] || 1;
}
function actOf(deckId, date) {
  const byDeck = store.activity[String(deckId)] || {};
  return byDeck[date] || { sets: 0, questions: 0, correct: 0 };
}
function bumpActivity(deckId, date, fn) {
  const key = String(deckId);
  if (!store.activity[key]) store.activity[key] = {};
  const cur = store.activity[key][date] || { sets: 0, questions: 0, correct: 0 };
  fn(cur);
  store.activity[key][date] = cur;
}

/* ================= 記録エンジン（元 recordAnswer の移植） ================= */
function isUncountedCorrect(deck, args) {
  if (args.result !== "correct") return false;
  if (args.source !== "set" || args.spaced) return false;
  if (!isVocabDeck(deck)) return false;
  if (args.answerFormat === "choice") return true;
  if (args.answerFormat === "write" || args.answerFormat === "spell") {
    return args.responseTimeMs != null && args.responseTimeMs > WRITE_FAST_LIMIT_MS;
  }
  return false;
}

function recordAnswer(deck, item, opts) {
  const { result, source = "set", hintUsed = false, spaced = false, responseTimeMs = null, answerFormat = null } = opts;
  const date = todayStr();
  const uncounted = isUncountedCorrect(deck, { result, source, spaced, responseTimeMs, answerFormat });
  const prev = progOf(item.id);
  const prevSnap = prev ? JSON.parse(JSON.stringify(prev)) : null;
  let status;
  let streak = prev?.correctStreak ?? 0;
  let wrong = prev?.wrongCount ?? 0;
  let unknown = prev?.unknownCount ?? 0;
  let reviewStage = prev?.reviewStage ?? 0;
  let nextReviewDate = prev?.nextReviewDate ?? null;

  if (spaced && prev?.status === "mastered") {
    if (result === "correct") {
      status = "mastered";
      if (!hintUsed) reviewStage = Math.min(reviewStage + 1, REVIEW_INTERVALS.length - 1);
      nextReviewDate = shiftDate(date, REVIEW_INTERVALS[reviewStage] ?? 14);
    } else {
      streak = 0;
      status = "learning";
      reviewStage = 0;
      nextReviewDate = null;
      if (result === "wrong") wrong += 1; else unknown += 1;
    }
  } else if (result === "correct") {
    if (hintUsed || uncounted) {
      status = prev?.status === "mastered" ? "mastered" : "learning";
    } else {
      streak += 1;
      status = streak >= 2 ? "mastered" : "learning";
      if (status === "mastered" && prev?.status !== "mastered") {
        reviewStage = 0;
        nextReviewDate = shiftDate(date, REVIEW_INTERVALS[0] ?? 1);
      }
    }
  } else {
    streak = 0;
    status = "learning";
    reviewStage = 0;
    nextReviewDate = null;
    if (result === "wrong") wrong += 1; else unknown += 1;
  }

  store.prog[String(item.id)] = {
    status,
    correctStreak: streak,
    wrongCount: wrong,
    unknownCount: unknown,
    lastResult: result,
    lastSeenAt: Date.now(),
    reviewStage,
    nextReviewDate,
  };
  store.log.push({ deckId: deck.id, wordId: item.id, result, source, date, prev: prevSnap });
  if (store.log.length > 500) store.log = store.log.slice(-500);
  if (source === "set") {
    bumpActivity(deck.id, date, (a) => {
      a.questions += 1;
      if (result === "correct") a.correct += 1;
    });
  }
  saveStore();
  return { status, slowCorrect: uncounted };
}

/* 取り消す：そのデッキの直近の記録を1つ戻す */
function undoLastAnswer(deckId) {
  for (let i = store.log.length - 1; i >= 0; i--) {
    const entry = store.log[i];
    if (String(entry.deckId) !== String(deckId)) continue;
    store.log.splice(i, 1);
    if (entry.prev) store.prog[String(entry.wordId)] = entry.prev;
    else delete store.prog[String(entry.wordId)];
    if (entry.source === "set") {
      bumpActivity(deckId, entry.date, (a) => {
        a.questions = Math.max(0, a.questions - 1);
        if (entry.result === "correct") a.correct = Math.max(0, a.correct - 1);
      });
    }
    saveStore();
    return { undone: true, wordId: entry.wordId };
  }
  return { undone: false, wordId: null };
}

function finishSet(deckId) {
  bumpActivity(deckId, todayStr(), (a) => { a.sets += 1; });
  saveStore();
}

function advanceLap(deck) {
  const stats = deckStats(deck, todayStr());
  if (stats.total === 0 || stats.mastered < stats.total) return null;
  const newLap = lapOf(deck.id) + 1;
  store.laps[String(deck.id)] = newLap;
  for (const item of deck.items) delete store.prog[String(item.id)];
  saveStore();
  return newLap;
}

/* ================= 集計 ================= */
function deckStats(deck, today) {
  let mastered = 0, learning = 0, weak = 0, dueCount = 0;
  for (const item of deck.items) {
    const p = progOf(item.id);
    if (!p) continue;
    if (p.status === "mastered") mastered++;
    else if (p.status === "learning") learning++;
    if (p.lastResult === "wrong" || p.lastResult === "unknown") weak++;
    if (p.status === "mastered" && (p.nextReviewDate == null || p.nextReviewDate <= today)) dueCount++;
  }
  const act = actOf(deck.id, today);
  return {
    total: deck.items.length,
    hintCount: hintCount(deck),
    mastered, learning, weak, dueCount,
    unseen: deck.items.length - mastered - learning,
    todaySets: act.sets, todayQuestions: act.questions, todayCorrect: act.correct,
  };
}
function computeStreak(today) {
  const days = new Set();
  for (const byDeck of Object.values(store.activity)) {
    for (const [date, a] of Object.entries(byDeck)) {
      if (a.questions > 0) days.add(date);
    }
  }
  let cursor = today;
  if (!days.has(cursor)) cursor = shiftDate(cursor, -1);
  let streak = 0;
  while (days.has(cursor)) {
    streak++;
    cursor = shiftDate(cursor, -1);
  }
  return streak;
}
function getSubjects(today) {
  const decks = allDecks();
  const byId = new Map(decks.map((d) => [String(d.id), d]));
  const subjects = RAW.subjects.map((s) => {
    const sDecks = s.deckIds.map((id) => byId.get(String(id))).filter(Boolean);
    const sum = (k) => sDecks.reduce((acc, d) => acc + deckStats(d, today)[k], 0);
    return {
      key: s.key, name: s.name, examDate: s.examDate,
      daysLeft: daysBetween(today, s.examDate),
      finished: s.examDate < today,
      total: sum("total"), mastered: sum("mastered"), learning: sum("learning"),
      unseen: sum("unseen"), weak: sum("weak"), dueCount: sum("dueCount"),
      decks: sDecks,
    };
  });
  const ordered = [...subjects].sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? 1 : -1;
    return a.examDate.localeCompare(b.examDate);
  });
  const recommended =
    ordered.find((s) => !s.finished && (s.total === 0 || s.mastered < s.total || s.dueCount > 0)) ?? null;
  return { subjects: ordered, recommendedKey: recommended?.key ?? null };
}

/* ================= 出題エンジン（元 startSet の移植） ================= */
function spreadKinds(items) {
  const out = [];
  const rest = [...items];
  while (rest.length > 0) {
    const prevKind = out.length > 0 ? (out[out.length - 1]?.kind ?? null) : null;
    let i = rest.findIndex((it) => it.kind == null || it.kind !== prevKind);
    if (i === -1) i = 0;
    out.push(rest.splice(i, 1)[0]);
  }
  return out;
}
function maskWordForSpell(word, correctStreak) {
  let letterNo = -1;
  return [...word].map((ch) => {
    if (!/[A-Za-z]/.test(ch)) return ch;
    letterNo += 1;
    if (letterNo === 0) return ch;
    if (correctStreak >= 1) return "＿";
    return letterNo % 2 === 0 ? ch : "＿";
  }).join("");
}
function buildChoices(deck, item) {
  const vocabDeck = isVocabDeck(deck);
  const candidates = deck.items.filter((o) => o.id !== item.id && o.answer !== item.answer);
  const sameKind = item.kind ? candidates.filter((o) => o.kind === item.kind) : [];
  const sameKindIds = new Set(sameKind.map((o) => o.id));
  const sameCategory = item.category
    ? candidates.filter((o) => o.category === item.category && !sameKindIds.has(o.id))
    : [];
  const groupedIds = new Set([...sameKindIds, ...sameCategory.map((o) => o.id)]);
  const otherCategory = candidates.filter((o) => !groupedIds.has(o.id));
  const orderGroup = (group) =>
    vocabDeck
      ? [
          ...shuffle(group.filter((o) => progOf(o.id)?.status !== "mastered")),
          ...shuffle(group.filter((o) => progOf(o.id)?.status === "mastered")),
        ]
      : shuffle(group);
  const others = [...orderGroup(sameKind), ...orderGroup(sameCategory), ...orderGroup(otherCategory)];
  const entries = [{ text: item.answer, item }];
  const usedTexts = new Set([item.answer]);
  for (const t of item.distractors || []) {
    if (entries.length >= 4) break;
    if (t !== item.answer && !usedTexts.has(t)) {
      entries.push({ text: t, item: null });
      usedTexts.add(t);
    }
  }
  for (const o of others) {
    if (entries.length >= 4) break;
    if (!usedTexts.has(o.answer)) {
      entries.push({ text: o.answer, item: o });
      usedTexts.add(o.answer);
    }
  }
  const choiceItems = shuffle(entries);
  const choices = choiceItems.map((c) => c.text);
  const choiceDetails = vocabDeck
    ? choiceItems.filter((c) => c.item !== null).map((c) => ({
        text: c.text, prompt: c.item.prompt, answer: c.text, isCorrect: c.item.id === item.id,
      }))
    : [];
  return { choices, correctIndex: choices.indexOf(item.answer), choiceDetails };
}
function makeQuestion(deck, item, format) {
  const q = {
    wordId: item.id, deckId: deck.id, deck, item,
    num: item.num, prompt: item.prompt, answer: item.answer,
    hint: item.hint, hint2: item.hint2, source: item.source,
    explanation: item.explanation,
    readingPrompt: item.readingPrompt, readingAnswer: item.readingAnswer,
    imagePrompt: item.imagePrompt, imageAnswer: item.imageAnswer,
    kind: item.kind,
    choices: [], correctIndex: 0, maskedPrompt: null, choiceDetails: [],
  };
  if (format === "write" || format === "solve") return q;
  if (format === "spell") {
    q.maskedPrompt = maskWordForSpell(item.prompt, progOf(item.id)?.correctStreak ?? 0);
    return q;
  }
  const built = buildChoices(deck, item);
  q.choices = built.choices;
  q.correctIndex = built.correctIndex;
  q.choiceDetails = built.choiceDetails;
  return q;
}
function buildSet(deck, mode, format, today) {
  const items = deck.items;
  if (items.length === 0) return [];
  const missed = [], learning = [], unseen = [];
  for (const w of items) {
    const p = progOf(w.id);
    if (p && (p.lastResult === "wrong" || p.lastResult === "unknown")) missed.push(w);
    else if (p?.status === "mastered") continue;
    else if (p?.status === "learning") learning.push(w);
    else unseen.push(w);
  }
  missed.sort((a, b) => (progOf(b.id)?.lastSeenAt ?? 0) - (progOf(a.id)?.lastSeenAt ?? 0));
  let pool;
  if (mode === "spaced") {
    pool = items
      .filter((w) => {
        const p = progOf(w.id);
        return p?.status === "mastered" && (p.nextReviewDate == null || p.nextReviewDate <= today);
      })
      .sort((a, b) => (progOf(a.id)?.nextReviewDate ?? "").localeCompare(progOf(b.id)?.nextReviewDate ?? ""));
  } else if (mode === "review") {
    pool = shuffle(items);
  } else if (mode === "weak") {
    pool = [...missed, ...shuffle(learning)];
  } else {
    pool = [...missed, ...shuffle(unseen), ...shuffle(learning)];
  }
  const picked = spreadKinds(pool.slice(0, 5));
  return picked.map((w) => makeQuestion(deck, w, format));
}
function interleaveSubjectPool(pool) {
  const out = [];
  const rest = [...pool];
  while (rest.length > 0) {
    const prev = out[out.length - 1];
    let i = 0;
    if (prev) {
      i = rest.findIndex(
        (it) => String(it.deck.id) !== String(prev.deck.id) &&
          (it.item.kind == null || prev.item.kind == null || it.item.kind !== prev.item.kind),
      );
      if (i === -1) i = rest.findIndex((it) => String(it.deck.id) !== String(prev.deck.id));
      if (i === -1) i = 0;
    }
    out.push(rest.splice(i, 1)[0]);
  }
  return out;
}
function buildSubjectSet(subject, mode, format, today) {
  const deckIds = subject.deckIds.filter((id) => !SUBJECT_SET_EXCLUDED_DECK_IDS.has(id));
  const all = [];
  for (const id of deckIds) {
    const deck = getDeck(id);
    if (!deck || isPracticeDeck(deck)) continue;
    for (const item of deck.items) all.push({ deck, item, prog: progOf(item.id) });
  }
  if (all.length === 0) return [];
  const isDue = (it) => it.prog?.status === "mastered" && (it.prog.nextReviewDate == null || it.prog.nextReviewDate <= today);
  const isMissed = (it) => it.prog != null && (it.prog.lastResult === "wrong" || it.prog.lastResult === "unknown");
  const due = all.filter(isDue).sort((a, b) => (a.prog?.nextReviewDate ?? "").localeCompare(b.prog?.nextReviewDate ?? ""));
  const missed = shuffle(all.filter((it) => !isDue(it) && isMissed(it)));
  missed.sort((a, b) => (b.prog?.lastSeenAt ?? 0) - (a.prog?.lastSeenAt ?? 0));
  const unseen = shuffle(all.filter((it) => !isDue(it) && !isMissed(it) && it.prog?.status !== "mastered" && it.prog?.status !== "learning"));
  const learning = shuffle(all.filter((it) => !isDue(it) && !isMissed(it) && it.prog?.status === "learning"));
  let pool;
  if (mode === "spaced") pool = due;
  else if (mode === "review") pool = shuffle(all);
  else if (mode === "weak") pool = [...missed, ...learning];
  else pool = [...due, ...missed, ...unseen, ...learning];
  const picked = interleaveSubjectPool(pool).slice(0, 5);
  return picked.map(({ deck, item }) => {
    const fmt = format === "spell" && !isVocabDeck(deck) ? "write" : format;
    const q = makeQuestion(deck, item, fmt);
    q.format = fmt;
    return q;
  });
}
function buildFormulaCheck(deck) {
  const items = deck.items;
  const byWord = (w) => progOf(w.id);
  const errScore = (w) => {
    const p = byWord(w);
    return (p?.wrongCount ?? 0) + (p?.unknownCount ?? 0);
  };
  const missed = [], unseen = [], rest = [];
  for (const w of items) {
    const p = byWord(w);
    if (p && (p.lastResult === "wrong" || p.lastResult === "unknown")) missed.push(w);
    else if (!p) unseen.push(w);
    else rest.push(w);
  }
  missed.sort((a, b) => errScore(b) - errScore(a) || (byWord(b)?.lastSeenAt ?? 0) - (byWord(a)?.lastSeenAt ?? 0));
  rest.sort((a, b) => {
    const am = byWord(a)?.status === "mastered" ? 1 : 0;
    const bm = byWord(b)?.status === "mastered" ? 1 : 0;
    return am - bm || errScore(b) - errScore(a);
  });
  return [...missed, ...unseen, ...rest].map((w) => makeQuestion(deck, w, "write"));
}

/* ================= 入力式の採点（元の typedAnswerMatches の移植） ================= */
const normalizeTyped = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");
const canonicalizeParens = (s) =>
  s.replace(/\(/g, "（").replace(/\)/g, "）").replace(/\s*（\s*/g, "（").replace(/\s*）/g, "）");
function splitTypedParts(text) {
  const parts = [];
  let depth = 0, cur = "";
  for (const ch of text) {
    if (ch === "（") depth += 1;
    else if (ch === "）") depth = Math.max(0, depth - 1);
    if (depth === 0 && /[/／、,，・\n]/.test(ch)) {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}
function typedAnswerMatches(typedRaw, expectedRaw) {
  const typed = canonicalizeParens(normalizeTyped(typedRaw));
  const expected = canonicalizeParens(normalizeTyped(expectedRaw));
  if (typed === expected) return true;
  const expectedParts = splitTypedParts(expected);
  if (expectedParts.length < 2) {
    const groups = [...expected.matchAll(/（([^）]*)）/g)];
    if (groups.length === 0) return false;
    const candidates = new Set();
    const withoutParens = expected.replace(/（[^）]*）/g, "").replace(/\s+/g, " ").trim();
    if (withoutParens) candidates.add(withoutParens);
    const beforeParens = expected.slice(0, expected.indexOf("（")).trim();
    if (beforeParens) candidates.add(beforeParens);
    for (const g of groups) {
      const inside = (g[1] ?? "").trim();
      if (inside) candidates.add(inside);
    }
    return candidates.has(typed);
  }
  const stripLabel = (part) => {
    const i = part.indexOf("＝");
    return i >= 0 ? part.slice(i + 1).trim() : part;
  };
  const typedParts = splitTypedParts(typed);
  if (
    typedParts.length === expectedParts.length &&
    expectedParts.every((part, i) => typedParts[i] === part || typedParts[i] === stripLabel(part))
  ) return true;
  const tokens = (parts) => parts.flatMap((p) => p.split(" ").filter(Boolean));
  const typedTokens = tokens(typedParts.length > 0 ? typedParts : [typed]);
  const sameTokens = (a, b) => a.length === b.length && a.every((t, i) => t === b[i]);
  return (
    sameTokens(typedTokens, tokens(expectedParts)) ||
    sameTokens(typedTokens, tokens(expectedParts.map(stripLabel)))
  );
}
function completedSentence(q) {
  const base = q.prompt.replace(/[（(]\s*語群\s*[:：][^）)]*[）)]/g, "").replace(/\s+/g, " ").trim();
  if (!base.includes("＿＿")) return null;
  const parts = q.answer.split("/").map((p) => p.trim()).filter(Boolean);
  let i = 0;
  return base.replace(/＿＿/g, () => parts[i++] ?? "＿＿");
}

/* ================= 読み上げ ================= */
const AUTO_READ_KEY = "study-app-auto-read";
const SPEECH_RATE_KEY = "study-app-speech-rate";
const SYMBOL_SPEECH_KEY = "study-app-symbol-speech";
const SPEECH_RATES = [0.75, 1, 1.25];
function loadAutoRead() {
  try { return localStorage.getItem(AUTO_READ_KEY) !== "off"; } catch { return true; }
}
function loadSpeechRate() {
  try {
    const v = Number(localStorage.getItem(SPEECH_RATE_KEY));
    return SPEECH_RATES.includes(v) ? v : 1;
  } catch { return 1; }
}
function loadSymbolSpeech() {
  try { return localStorage.getItem(SYMBOL_SPEECH_KEY) !== "off"; } catch { return true; }
}
function saveSetting(key, v) {
  try { localStorage.setItem(key, v); } catch {}
}
function englishCueSpeechText(raw) {
  const text = raw
    .replace(/[（(]\s*語群\s*[:：][^）)]*[）)]/g, "")
    .replace(/語群\s*[:：].*$/, "")
    .replace(/^[぀-ヿ一-鿿]+[:：]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  if (text.includes("？")) return null;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (latin === 0) return null;
  const jp = (text.match(/[぀-ヿ一-鿿]/g) ?? []).length;
  if (latin < jp * 3) return null;
  return text;
}
function speakWithLang(text, lang, rate) {
  try {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = rate ?? loadSpeechRate();
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch {}
}
function speakEn(text) { speakWithLang(text, "en-US"); }
let currentUtterance = null;
function speakUntilEnd(text, lang, onDone) {
  let done = false;
  const finish = () => { if (!done) { done = true; onDone(); } };
  try {
    if (!("speechSynthesis" in window)) { finish(); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = loadSpeechRate();
    u.onend = finish;
    u.onerror = finish;
    currentUtterance = u;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch { finish(); }
}
function stopSpeaking() {
  try {
    if (currentUtterance) {
      currentUtterance.onend = null;
      currentUtterance.onerror = null;
      currentUtterance = null;
    }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  } catch {}
}
function spokenText(raw, reading, enabled) {
  return enabled && reading ? reading : raw;
}

/* ================= 共通UI部品 ================= */
const appRoot = document.getElementById("app");
const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightbox-img");
lightbox.addEventListener("click", () => { lightbox.hidden = true; lightboxImg.src = ""; });
function wordImage(src, alt) {
  const img = el("img", "word-img");
  img.src = src;
  img.alt = alt || "図";
  img.loading = "lazy";
  img.addEventListener("click", (e) => {
    e.stopPropagation();
    lightboxImg.src = src;
    lightbox.hidden = false;
  });
  return img;
}
function sourceLine(source) {
  if (!source) return null;
  return el("p", "source", `出典：${formatSource(source)}`);
}
function speakButton(text, lang) {
  const b = el("button", "icon-btn", "🔊");
  b.type = "button";
  b.setAttribute("aria-label", "発音を聞く");
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    speakWithLang(text, lang || "en-US");
  });
  return b;
}
function symbolMeanings(text) {
  const wrap = el("div", "mt-s");
  const btn = el("button", "btn-ghost", "💡 記号の意味を見る");
  btn.style.width = "100%";
  btn.style.padding = "11px";
  const panel = el("div", "note-box");
  panel.hidden = true;
  const title = el("p", "result-ok", "💡 記号の意味");
  title.style.margin = "0 0 6px";
  panel.appendChild(title);
  for (const entry of text.split("、").map((s) => s.trim()).filter(Boolean)) {
    panel.appendChild(el("div", null, entry));
  }
  btn.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    btn.textContent = panel.hidden ? "💡 記号の意味を見る" : "💡 記号の意味を閉じる";
  });
  wrap.appendChild(btn);
  wrap.appendChild(panel);
  return wrap;
}
function explanationBlock(explanation) {
  const wrap = el("div", "mt-s");
  const btn = el("button", "btn-ghost", "📖 解説を見る");
  btn.style.width = "100%";
  btn.style.padding = "11px";
  btn.style.borderColor = "var(--accent)";
  btn.style.background = "var(--accent-soft)";
  const panel = el("div", "note-box", explanation);
  panel.hidden = true;
  btn.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    btn.textContent = panel.hidden ? "📖 解説を見る" : "📖 解説を閉じる";
  });
  wrap.appendChild(btn);
  wrap.appendChild(panel);
  return wrap;
}
function statusBadge(item) {
  const p = progOf(item.id);
  if (!p) return el("span", "badge badge-unseen", "未学習");
  if (p.status === "mastered") return el("span", "badge badge-mastered", "マスター");
  return el("span", "badge badge-learning", "学習中");
}
function bar(mastered, learning, total) {
  const wrap = el("div", "bar");
  const m = el("span", "b-mastered");
  m.style.width = total > 0 ? `${(mastered / total) * 100}%` : "0%";
  const l = el("span", "b-learning");
  l.style.width = total > 0 ? `${(learning / total) * 100}%` : "0%";
  wrap.appendChild(m);
  wrap.appendChild(l);
  return wrap;
}
function ring(mastered, total) {
  const pct = total > 0 ? mastered / total : 0;
  const r = 26, c = 2 * Math.PI * r;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "64");
  svg.setAttribute("height", "64");
  svg.setAttribute("viewBox", "0 0 64 64");
  const bg = document.createElementNS(ns, "circle");
  bg.setAttribute("cx", "32"); bg.setAttribute("cy", "32"); bg.setAttribute("r", String(r));
  bg.setAttribute("fill", "none"); bg.setAttribute("stroke", "var(--surface-alt)"); bg.setAttribute("stroke-width", "7");
  const fg = document.createElementNS(ns, "circle");
  fg.setAttribute("cx", "32"); fg.setAttribute("cy", "32"); fg.setAttribute("r", String(r));
  fg.setAttribute("fill", "none"); fg.setAttribute("stroke", "var(--accent)"); fg.setAttribute("stroke-width", "7");
  fg.setAttribute("stroke-linecap", "round");
  fg.setAttribute("stroke-dasharray", `${c * pct} ${c}`);
  fg.setAttribute("transform", "rotate(-90 32 32)");
  const t = document.createElementNS(ns, "text");
  t.setAttribute("x", "32"); t.setAttribute("y", "37"); t.setAttribute("text-anchor", "middle");
  t.setAttribute("font-size", "14"); t.setAttribute("font-weight", "900"); t.setAttribute("fill", "var(--text)");
  t.textContent = `${Math.round(pct * 100)}%`;
  svg.appendChild(bg); svg.appendChild(fg); svg.appendChild(t);
  return svg;
}

/* ================= 画面遷移 ================= */
let view = { name: "home", tab: "home" };
let homeState = {
  deckId: (() => { try { return localStorage.getItem("study-app-deck"); } catch { return null; } })(),
  format: (() => { try { return localStorage.getItem("study-app-format") || "choice"; } catch { return "choice"; } })(),
};
function nav(next) {
  if (typeof autoPlayCleanup === "function") {
    autoPlayCleanup();
    autoPlayCleanup = null;
  }
  stopSpeaking();
  view = next;
  render();
  window.scrollTo(0, 0);
}
function header() {
  const h = el("div", "app-header");
  h.appendChild(el("h1", null, "勉強アプリ"));
  h.appendChild(el("span", "sub", "静的版（進捗はこの端末に保存）"));
  return h;
}
function bottomNav(active) {
  const navEl = el("nav", "bottom-nav");
  const tabs = [
    { id: "home", label: "ホーム", icon: "🏠" },
    { id: "cards", label: "カード", icon: "🃏" },
    { id: "calendar", label: "カレンダー", icon: "📅" },
    { id: "list", label: "リスト", icon: "📋" },
  ];
  for (const t of tabs) {
    const b = el("button", active === t.id ? "active" : "", "");
    const ic = el("span", "ic", t.icon);
    b.appendChild(ic);
    b.appendChild(document.createTextNode(t.label));
    b.addEventListener("click", () => nav({ name: "home", tab: t.id }));
    navEl.appendChild(b);
  }
  return navEl;
}
function shell(activeTab, contentNodes) {
  appRoot.innerHTML = "";
  appRoot.appendChild(header());
  for (const n of contentNodes) if (n) appRoot.appendChild(n);
  appRoot.appendChild(bottomNav(activeTab));
}

/* ================= ホーム ================= */
function renderHome() {
  const today = todayStr();
  const decks = allDecks();
  let activeDeck = decks.find((d) => String(d.id) === String(homeState.deckId)) || decks[0] || null;
  const nodes = [];

  /* ---- 教科別マネジメント ---- */
  const { subjects, recommendedKey } = getSubjects(today);
  const subjSec = el("section");
  const subjTitle = el("h2", "mt", "教科別マネジメント");
  subjTitle.style.fontSize = "15px";
  subjTitle.style.color = "var(--dim)";
  subjSec.appendChild(subjTitle);
  for (const s of subjects) {
    const card = el("div", "card subject-card" + (s.key === recommendedKey ? " recommended" : "") + (s.finished ? " finished" : ""));
    const head = el("div", "subject-head");
    const nameWrap = el("span", "name");
    nameWrap.textContent = s.name + " ";
    if (s.key === recommendedKey) nameWrap.appendChild(el("span", "badge badge-rec", "次はこれ"));
    if (s.finished) nameWrap.appendChild(el("span", "badge badge-unseen", "終了"));
    head.appendChild(nameWrap);
    const dateLabel = s.finished
      ? `${s.examDate} 終了`
      : s.daysLeft === 0
        ? `${s.examDate}（今日！）`
        : `${s.examDate}（あと${s.daysLeft}日）`;
    head.appendChild(el("span", "date", dateLabel));
    card.appendChild(head);
    if (s.total > 0) {
      card.appendChild(el("p", "small dim mt-s", `マスター ${s.mastered} / ${s.total} ・ 学習中 ${s.learning} ・ 未学習 ${s.unseen} ・ 苦手 ${s.weak}${s.dueCount > 0 ? ` ・ 復習期限 ${s.dueCount}` : ""}`));
      const b = bar(s.mastered, s.learning, s.total);
      b.style.marginTop = "8px";
      card.appendChild(b);
      const chips = el("div", "chips mt-s");
      for (const d of s.decks) {
        const st = deckStats(d, today);
        const chip = el("button", "chip", `${d.name}（${st.mastered}/${st.total}）`);
        chip.addEventListener("click", () => {
          homeState.deckId = d.id;
          saveSetting("study-app-deck", String(d.id));
          nav({ name: "home", tab: "home" });
        });
        chips.appendChild(chip);
      }
      card.appendChild(chips);
      const btnRow = el("div", "row-flex mt");
      const startBtn = el("button", "btn-chunky grow", "教科まとめ勉強（5問）");
      startBtn.style.padding = "12px";
      startBtn.addEventListener("click", () =>
        nav({ name: "subjectSet", subjectKey: s.key, mode: "daily", format: effectiveFormat(activeDeck) }));
      btnRow.appendChild(startBtn);
      if (s.weak > 0) {
        const weakBtn = el("button", "btn-soft", "苦手特訓");
        weakBtn.style.padding = "12px 14px";
        weakBtn.addEventListener("click", () =>
          nav({ name: "subjectSet", subjectKey: s.key, mode: "weak", format: effectiveFormat(activeDeck) }));
        btnRow.appendChild(weakBtn);
      }
      if (s.dueCount > 0) {
        const spBtn = el("button", "btn-soft", `間隔復習 ${s.dueCount}`);
        spBtn.style.padding = "12px 14px";
        spBtn.addEventListener("click", () =>
          nav({ name: "subjectSet", subjectKey: s.key, mode: "spaced", format: effectiveFormat(activeDeck) }));
        btnRow.appendChild(spBtn);
      }
      card.appendChild(btnRow);
    } else {
      card.appendChild(el("p", "small dim mt-s", "デッキなし（素材待ち）"));
    }
    subjSec.appendChild(card);
  }
  nodes.push(subjSec);

  /* ---- デッキパネル ---- */
  const deckSec = el("section");
  const deckTitle = el("h2", "mt", "今日の学習");
  deckTitle.style.fontSize = "15px";
  deckTitle.style.color = "var(--dim)";
  deckSec.appendChild(deckTitle);
  if (!activeDeck) {
    deckSec.appendChild(el("p", "card center dim", "リストがありません。「リスト」タブから追加してください。"));
    nodes.push(deckSec);
    shell("home", nodes);
    return;
  }
  const deck = activeDeck;
  const stats = deckStats(deck, today);
  const streak = computeStreak(today);
  const complete = stats.total > 0 && stats.mastered >= stats.total;
  const problem = isProblemDeck(deck);
  const vocab = isVocabDeck(deck);

  const panel = el("div", "card");
  const sel = el("select", "deck-select");
  for (const d of decks) {
    const opt = el("option", null, d.name);
    opt.value = String(d.id);
    if (String(d.id) === String(deck.id)) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener("change", () => {
    homeState.deckId = sel.value;
    saveSetting("study-app-deck", sel.value);
    nav({ name: "home", tab: "home" });
  });
  panel.appendChild(sel);

  const headRow = el("div", "row-flex mt");
  headRow.style.alignItems = "flex-start";
  const info = el("div", "grow");
  info.appendChild(el("p", null, `${lapOf(deck.id)}周目 ・ あと ${stats.total - stats.mastered} ${problem ? "問" : "語"}でコンプリート`));
  info.firstChild.style.fontWeight = "800";
  const streakP = el("p", "mt-s", `🔥 ${streak}日連続`);
  streakP.style.fontWeight = "900";
  streakP.style.color = "var(--streak)";
  info.appendChild(streakP);
  headRow.appendChild(info);
  headRow.appendChild(ring(stats.mastered, stats.total));
  panel.appendChild(headRow);

  const grid = el("div", "grid3 mt");
  const mkStat = (v, k) => {
    const box = el("div", "stat-box");
    box.appendChild(el("div", "v", String(v)));
    box.appendChild(el("div", "k", k));
    return box;
  };
  grid.appendChild(mkStat(stats.todaySets, "今日のセット"));
  grid.appendChild(mkStat(stats.todayQuestions, "今日の問題数"));
  grid.appendChild(mkStat(stats.todayQuestions > 0 ? `${Math.round((stats.todayCorrect / stats.todayQuestions) * 100)}%` : "—", "今日の正答率"));
  panel.appendChild(grid);

  if (!complete && !problem) {
    const fmt = effectiveFormat(deck);
    const seg = el("div", "seg mt");
    const mkFmt = (id, label) => {
      const b = el("button", fmt === id ? "on" : "", label);
      b.addEventListener("click", () => {
        homeState.format = id;
        saveSetting("study-app-format", id);
        nav({ name: "home", tab: "home" });
      });
      return b;
    };
    seg.appendChild(mkFmt("choice", `4択（${deck.promptLabel}→${deck.answerLabel}）`));
    seg.appendChild(mkFmt("write", deck.writeDirection === "answer" ? `書く（${deck.promptLabel}→${deck.answerLabel}）` : `書く（${deck.answerLabel}→${deck.promptLabel}）`));
    if (vocab) seg.appendChild(mkFmt("spell", `スペル（${deck.answerLabel}→${deck.promptLabel}）`));
    panel.appendChild(seg);
    if (vocab) panel.appendChild(el("p", "small dim center mt-s", "4択は練習用（マスター判定は書く・スペルだけ）"));
  }

  /* 設定（読み上げ） */
  const settings = el("div", "mt");
  settings.style.background = "var(--surface-alt)";
  settings.style.borderRadius = "18px";
  settings.style.padding = "6px 14px";
  const autoReadRow = el("label", "toggle-row");
  const arText = el("span", null, "");
  arText.appendChild(el("strong", null, "問題の英語を自動で読み上げ"));
  const arSub = el("span", "small dim", "問題に英語が出てきたら表示時に読み上げます（答えは読み上げません）");
  arSub.style.display = "block";
  arText.appendChild(arSub);
  const arChk = document.createElement("input");
  arChk.type = "checkbox";
  arChk.checked = loadAutoRead();
  arChk.addEventListener("change", () => saveSetting(AUTO_READ_KEY, arChk.checked ? "on" : "off"));
  autoReadRow.appendChild(arText);
  autoReadRow.appendChild(arChk);
  settings.appendChild(autoReadRow);
  const symRow = el("label", "toggle-row");
  const symText = el("span", null, "");
  symText.appendChild(el("strong", null, "記号を説明して読む"));
  const symSub = el("span", "small dim", "公式の読み上げで記号の意味も一緒に読みます");
  symSub.style.display = "block";
  symText.appendChild(symSub);
  const symChk = document.createElement("input");
  symChk.type = "checkbox";
  symChk.checked = loadSymbolSpeech();
  symChk.addEventListener("change", () => saveSetting(SYMBOL_SPEECH_KEY, symChk.checked ? "on" : "off"));
  symRow.appendChild(symText);
  symRow.appendChild(symChk);
  settings.appendChild(symRow);
  const rateRow = el("div", "mt-s");
  rateRow.appendChild(el("p", "small dim", "読み上げ速度"));
  const rateSeg = el("div", "seg");
  rateSeg.style.background = "var(--surface)";
  for (const r of SPEECH_RATES) {
    const b = el("button", loadSpeechRate() === r ? "on" : "", r === 0.75 ? "ゆっくり 0.75" : r === 1 ? "ふつう 1.0" : "はやい 1.25");
    b.addEventListener("click", () => {
      saveSetting(SPEECH_RATE_KEY, String(r));
      nav({ name: "home", tab: "home" });
    });
    rateSeg.appendChild(b);
  }
  rateRow.appendChild(rateSeg);
  settings.appendChild(rateRow);
  panel.appendChild(settings);

  if (complete) {
    panel.appendChild(el("p", "center mt", `全${stats.total}${problem ? "問" : "語"}コンプリート！おめでとう`));
    const lapBtn = el("button", "btn-chunky btn-main", `${lapOf(deck.id) + 1}周目に挑戦する`);
    lapBtn.addEventListener("click", () => {
      if (advanceLap(deck)) nav({ name: "home", tab: "home" });
    });
    panel.appendChild(lapBtn);
  } else if (problem) {
    const startBtn = el("button", "btn-chunky btn-main", "▶ 計算演習スタート（5問）");
    startBtn.addEventListener("click", () => nav({ name: "solve", deckId: deck.id, mode: "daily" }));
    panel.appendChild(startBtn);
    panel.appendChild(el("p", "small dim center mt-s", "問題を見て自分で計算 → ヒントで公式を確認 → 答え合わせで自己採点。ヒントを見た問題は「できた」でもマスターに近づきません（マスターはヒントなしで連続2回）"));
  } else {
    const startBtn = el("button", "btn-chunky btn-main", "▶ 今日の5問スタート");
    startBtn.addEventListener("click", () =>
      nav({ name: "set", deckId: deck.id, mode: "daily", format: effectiveFormat(deck) }));
    panel.appendChild(startBtn);
  }
  if (!complete && isCircuitsDeck(deck)) {
    const fcBtn = el("button", "btn-ghost btn-main", `公式チェック（全${stats.total}問）`);
    fcBtn.style.marginTop = "10px";
    fcBtn.addEventListener("click", () => nav({ name: "formula", deckId: deck.id }));
    panel.appendChild(fcBtn);
  }
  deckSec.appendChild(panel);

  /* ---- 復習 ---- */
  const revSec = el("section");
  const revTitle = el("h2", "mt", "復習");
  revTitle.style.fontSize = "15px";
  revTitle.style.color = "var(--dim)";
  revSec.appendChild(revTitle);
  const revCard = el("div", "card");
  const revGrid = el("div", "grid2");
  const mkRev = (label, sub, disabled, onClick) => {
    const b = el("button", "btn-soft");
    b.style.padding = "14px 10px";
    b.style.borderRadius = "18px";
    b.appendChild(el("span", null, label));
    const s = el("span", "small dim", sub);
    s.style.display = "block";
    b.appendChild(s);
    b.disabled = !!disabled;
    b.addEventListener("click", onClick);
    return b;
  };
  revGrid.appendChild(mkRev(
    `間隔復習${stats.dueCount > 0 ? `（${stats.dueCount}）` : ""}`,
    "マスター済みの復習期限が来たもの",
    stats.dueCount === 0,
    () => nav(problem
      ? { name: "solve", deckId: deck.id, mode: "spaced" }
      : { name: "set", deckId: deck.id, mode: "spaced", format: effectiveFormat(deck) }),
  ));
  revGrid.appendChild(mkRev(
    `苦手特訓${stats.weak > 0 ? `（${stats.weak}）` : ""}`,
    "間違えた・わからなかったもの",
    stats.weak === 0,
    () => nav(problem
      ? { name: "solve", deckId: deck.id, mode: "weak" }
      : { name: "set", deckId: deck.id, mode: "weak", format: effectiveFormat(deck) }),
  ));
  revCard.appendChild(revGrid);
  const reviewBtn = el("button", "btn-soft btn-main");
  reviewBtn.style.marginTop = "10px";
  reviewBtn.textContent = `ぜんぶ復習（全${stats.total}${problem ? "問" : "語"}から出題・記録しません）`;
  reviewBtn.addEventListener("click", () =>
    nav(problem
      ? { name: "solve", deckId: deck.id, mode: "review" }
      : { name: "set", deckId: deck.id, mode: "review", format: effectiveFormat(deck) }));
  revCard.appendChild(reviewBtn);
  if (!problem) {
    const apBtn = el("button", "btn-ghost btn-main", "🔊 自動で流す（音声つき）— 聞き流し用");
    apBtn.style.marginTop = "10px";
    apBtn.addEventListener("click", () => nav({ name: "autoplay", deckId: deck.id }));
    revCard.appendChild(apBtn);
  }
  revSec.appendChild(revCard);

  /* 内訳 */
  const brk = el("div", "card");
  brk.appendChild(el("h2", null, "このリストの内訳"));
  const bb = bar(stats.mastered, stats.learning, stats.total);
  bb.style.marginTop = "10px";
  brk.appendChild(bb);
  brk.appendChild(el("p", "small dim mt-s", `● マスター ${stats.mastered} ・ ● 学習中 ${stats.learning} ・ ○ 未学習 ${stats.unseen} ・ ● 苦手 ${stats.weak}`));
  revSec.appendChild(brk);
  nodes.push(deckSec);
  nodes.push(revSec);
  shell("home", nodes);
}
function effectiveFormat(deck) {
  let f = homeState.format;
  if (!["choice", "write", "spell"].includes(f)) f = "choice";
  if (f === "spell" && deck && !isVocabDeck(deck)) f = "write";
  return f;
}

/* ================= セット画面（デッキ別・教科横断 共通） ================= */
function sessionShell(title, sub) {
  appRoot.innerHTML = "";
  appRoot.appendChild(header());
  const wrap = el("div");
  const head = el("div", "row-flex mt");
  const back = el("button", "btn-soft", "← もどる");
  back.style.padding = "8px 14px";
  back.addEventListener("click", () => nav({ name: "home", tab: "home" }));
  head.appendChild(back);
  const t = el("div", "grow");
  t.appendChild(el("strong", null, title));
  if (sub) {
    const s = el("span", "small dim", sub);
    s.style.display = "block";
    t.appendChild(s);
  }
  head.appendChild(t);
  wrap.appendChild(head);
  const body = el("div");
  wrap.appendChild(body);
  appRoot.appendChild(wrap);
  appRoot.appendChild(bottomNav("home"));
  return body;
}
function emptyMessage(mode, isProblem) {
  if (mode === "weak") return isProblem ? "苦手な問題は今のところありません" : "苦手な単語は今のところありません";
  if (mode === "spaced") return isProblem ? "今日が復習日のマスター問題はありません" : "今日が復習日のマスター単語はありません";
  return "このリストにはまだ問題がありません";
}
function runSetSession(cfg) {
  // cfg: { title, sub, mode, format (固定 or null), questions, rebuild(), }
  const mode = cfg.mode;
  const isReview = mode === "review";
  const isSpaced = mode === "spaced";
  const body = sessionShell(cfg.title, cfg.sub);
  if (!cfg.questions || cfg.questions.length === 0) {
    const c = el("div", "card center");
    c.appendChild(el("p", null, emptyMessage(mode, false)));
    body.appendChild(c);
    return;
  }
  const S = {
    questions: cfg.questions,
    idx: 0,
    phase: "ask", // ask | reveal | done
    picked: null, typed: "", gaveUp: false,
    records: [],
    requeue: new Map(),
    qStart: Date.now(),
    last: null, // {result, elapsedMs, slow, practice}
    finished: false,
    spokenCueKey: null, spokenRevealKey: null,
  };
  const fmtOf = (q) => q.format || cfg.format;
  const q = () => S.questions[S.idx];

  function timingFor(result) {
    const cur = q();
    const elapsedMs = Math.max(0, Date.now() - S.qStart);
    const slow = result === "correct" && !isSpaced && fmtOf(cur) !== "choice" &&
      isVocabDeck(cur.deck) && (fmtOf(cur) === "write" || fmtOf(cur) === "spell") && elapsedMs > WRITE_FAST_LIMIT_MS;
    const practice = result === "correct" && !isSpaced && isVocabDeck(cur.deck) && fmtOf(cur) === "choice";
    return { elapsedMs, slow, practice };
  }
  function doRecord(result, extra) {
    const cur = q();
    const t = timingFor(result);
    S.last = { result, ...t };
    S.records.push({ question: cur, result, typed: extra?.typed, ...t });
    if (!isReview) {
      recordAnswer(cur.deck, cur.item, {
        result, source: "set", spaced: isSpaced,
        responseTimeMs: t.elapsedMs, answerFormat: fmtOf(cur),
      });
    }
    S.phase = "reveal";
    renderQ();
  }
  function answer(choiceIdx) {
    if (S.phase !== "ask") return;
    const cur = q();
    S.picked = choiceIdx;
    doRecord(choiceIdx === cur.correctIndex ? "correct" : "wrong");
  }
  function submitWrite() {
    if (S.phase !== "ask" || !S.typed.trim()) return;
    const cur = q();
    const expected = cur.deck.writeDirection === "answer" ? cur.answer : cur.prompt;
    const result = typedAnswerMatches(S.typed, expected) ? "correct" : "wrong";
    doRecord(result, { typed: S.typed });
  }
  function dontKnow() {
    if (S.phase !== "ask") return;
    S.gaveUp = true;
    doRecord("unknown");
  }
  function undo() {
    const cur = q();
    const r = undoLastAnswer(cur.deckId);
    if (!r.undone) return;
    S.records.pop();
    S.picked = null; S.gaveUp = false; S.typed = ""; S.last = null;
    S.phase = "ask";
    S.qStart = Date.now();
    renderQ();
  }
  function next() {
    const cur = q();
    if ((mode === "daily" || mode === "weak") && cur) {
      const last = S.records[S.records.length - 1];
      if (last && last.question.wordId === cur.wordId && last.result !== "correct") {
        const used = S.requeue.get(cur.wordId) ?? 0;
        if (used < 2) {
          S.requeue.set(cur.wordId, used + 1);
          const insertAt = Math.min(S.idx + 3, S.questions.length);
          S.questions = [...S.questions.slice(0, insertAt), cur, ...S.questions.slice(insertAt)];
        }
      }
    }
    if (S.idx + 1 < S.questions.length) {
      S.idx += 1;
      S.picked = null; S.gaveUp = false; S.typed = ""; S.last = null;
      S.phase = "ask";
      S.qStart = Date.now();
      renderQ();
    } else {
      if (!S.finished) {
        S.finished = true;
        if (!isReview) {
          for (const deckId of new Set(S.questions.map((x) => x.deckId))) finishSet(deckId);
        }
      }
      S.phase = "done";
      renderQ();
    }
  }
  function maybeSpeakCue() {
    const cur = q();
    if (!cur || S.phase !== "ask") return;
    const key = `${S.idx}-${cur.wordId}-${S.records.length}`;
    if (S.spokenCueKey === key) return;
    S.spokenCueKey = key;
    if (!loadAutoRead()) return;
    const fmt = fmtOf(cur);
    const isTyped = fmt === "write" || fmt === "spell";
    const cue = isTyped ? (cur.deck.writeDirection === "answer" ? cur.prompt : cur.answer) : cur.prompt;
    const text = englishCueSpeechText(cue);
    if (text) speakWithLang(text, "en-US", loadSpeechRate());
  }
  function maybeSpeakReveal() {
    const cur = q();
    if (!cur || S.phase !== "reveal") return;
    const key = `${S.idx}-${cur.wordId}-${S.records.length}`;
    if (S.spokenRevealKey === key) return;
    S.spokenRevealKey = key;
    const fmt = fmtOf(cur);
    if (fmt === "write" && isVocabDeck(cur.deck)) {
      speakEn(cur.deck.writeDirection === "answer" ? cur.answer : cur.prompt);
    } else if (isFillInDeck(cur.deck)) {
      const sentence = completedSentence(cur);
      if (sentence) speakEn(sentence);
    }
  }

  function renderQ() {
    body.innerHTML = "";
    if (S.phase === "done") { renderEnd(); return; }
    const cur = q();
    const fmt = fmtOf(cur);
    const deck = cur.deck;
    const isTyped = fmt === "write" || fmt === "spell";

    const prog = el("div", "progress-line");
    const fill = el("span");
    fill.style.width = `${(S.idx / Math.max(1, S.questions.length)) * 100}%`;
    prog.appendChild(fill);
    body.appendChild(prog);
    body.appendChild(el("p", "small dim mt-s", `${S.idx + 1} / ${S.questions.length} 問目${cfg.subDeckLabel ? ` ・ ${deck.name}` : ""}${isSpaced ? " ・ 間隔復習" : ""}${isReview ? " ・ ぜんぶ復習" : ""}`));

    const card = el("div", "card pop-in");
    if (cur.num != null) card.appendChild(el("p", "q-num", `No.${cur.num}`));
    /* キュー表示 */
    if (fmt === "spell") {
      card.appendChild(el("p", "q-prompt", cur.answer));
      const masked = el("p", "center", cur.maskedPrompt || "");
      masked.style.fontSize = "26px";
      masked.style.fontWeight = "900";
      masked.style.letterSpacing = "2px";
      card.appendChild(masked);
      const spRow = el("div", "center mt-s");
      const spb = speakButton(cur.prompt, "en-US");
      spb.style.width = "44px"; spb.style.height = "44px";
      spRow.appendChild(spb);
      spRow.appendChild(el("span", "small dim", " 発音を聞く（手動）"));
      card.appendChild(spRow);
    } else if (isTyped) {
      const cue = deck.writeDirection === "answer" ? cur.prompt : cur.answer;
      card.appendChild(el("p", "q-prompt", cue));
    } else {
      card.appendChild(el("p", "q-prompt", cur.prompt));
    }
    if (cur.imagePrompt) card.appendChild(wordImage(cur.imagePrompt, "問題の図"));
    const src = sourceLine(cur.source);
    if (src) card.appendChild(src);
    body.appendChild(card);

    const area = el("div", "mt");
    if (S.phase === "ask") {
      if (fmt === "choice") {
        const grid = el("div", "choices");
        grid.style.marginTop = "0";
        cur.choices.forEach((c, i) => {
          const b = el("button", "choice", c);
          b.addEventListener("click", () => answer(i));
          grid.appendChild(b);
        });
        area.appendChild(grid);
      } else if (isTyped) {
        const input = document.createElement("input");
        input.className = "typed";
        input.type = "text";
        input.placeholder = deck.writeDirection === "answer" ? deck.answerLabel : deck.promptLabel;
        input.autocomplete = "off";
        input.addEventListener("input", () => { S.typed = input.value; });
        input.addEventListener("keydown", (e) => { if (e.key === "Enter") submitWrite(); });
        area.appendChild(input);
        const submit = el("button", "btn-chunky btn-main", "答える");
        submit.style.marginTop = "10px";
        submit.addEventListener("click", submitWrite);
        area.appendChild(submit);
      }
      const dk = el("button", "btn-soft btn-main", "わからない");
      dk.style.marginTop = "10px";
      dk.addEventListener("click", dontKnow);
      area.appendChild(dk);
    } else {
      /* --- 答え合わせ後 --- */
      const last = S.last;
      if (fmt === "choice") {
        const grid = el("div", "choices");
        grid.style.marginTop = "0";
        cur.choices.forEach((c, i) => {
          const b = el("button", "choice", c);
          if (i === cur.correctIndex) b.classList.add("correct");
          else if (i === S.picked) b.classList.add("wrong");
          b.disabled = true;
          grid.appendChild(b);
        });
        area.appendChild(grid);
      }
      const resBox = el("div", "card");
      resBox.style.marginTop = "12px";
      if (last.result === "correct") {
        let msg = `⭕ 正解！（${formatElapsed(last.elapsedMs)}秒）`;
        if (last.slow) msg = `⭕ 正解（${formatElapsed(last.elapsedMs)}秒・ゆっくりなのでマスター判定外）`;
        if (last.practice) msg = `⭕ 正解（${formatElapsed(last.elapsedMs)}秒・4択は練習用なのでマスター判定外）`;
        resBox.appendChild(el("p", "result-ok", msg));
      } else if (last.result === "unknown") {
        resBox.appendChild(el("p", "result-ng", "わからない → 苦手リストに入りました"));
      } else {
        resBox.appendChild(el("p", "result-ng", `❌ 不正解（${formatElapsed(last.elapsedMs)}秒）`));
      }
      const expected = deck.writeDirection === "answer" ? cur.answer : cur.prompt;
      const ansBox = el("div", "answer-box");
      if (isTyped && last.result === "wrong" && S.records[S.records.length - 1]?.typed) {
        ansBox.appendChild(document.createTextNode("正解："));
        ansBox.appendChild(spellingDiff(expected, S.records[S.records.length - 1].typed));
      } else {
        ansBox.textContent = `${deck.answerLabel}：${cur.answer}`;
      }
      resBox.appendChild(ansBox);
      if (isFillInDeck(deck)) {
        const sentence = completedSentence(cur);
        if (sentence) {
          const sRow = el("div", "row-flex mt-s");
          sRow.appendChild(el("span", "grow", sentence));
          sRow.appendChild(speakButton(sentence, "en-US"));
          resBox.appendChild(sRow);
        }
      }
      if (fmt === "choice" && cur.choiceDetails.length > 0) {
        const list = el("div", "mt-s");
        list.appendChild(el("p", "small dim", "選択肢の単語＝意味"));
        for (const cd of cur.choiceDetails) {
          const row = el("div", "row-flex");
          row.style.padding = "3px 0";
          row.appendChild(el("span", "grow", `${cd.isCorrect ? "✔ " : ""}${cd.prompt} ＝ ${cd.answer}`));
          row.appendChild(speakButton(cd.prompt, "en-US"));
          list.appendChild(row);
        }
        resBox.appendChild(list);
      }
      if (cur.imageAnswer) resBox.appendChild(wordImage(cur.imageAnswer, "答えの図"));
      const src2 = sourceLine(cur.source);
      if (src2) resBox.appendChild(src2);
      if (cur.explanation) resBox.appendChild(explanationBlock(cur.explanation));
      area.appendChild(resBox);

      const btnRow = el("div", "row-flex mt");
      if (!isReview) {
        const undoBtn = el("button", "btn-soft", "取り消す");
        undoBtn.style.padding = "12px 16px";
        undoBtn.addEventListener("click", undo);
        btnRow.appendChild(undoBtn);
      }
      const nextBtn = el("button", "btn-chunky grow", S.idx + 1 < S.questions.length ? "次の問題へ" : "結果を見る");
      nextBtn.style.padding = "13px";
      nextBtn.addEventListener("click", next);
      btnRow.appendChild(nextBtn);
      area.appendChild(btnRow);
    }
    body.appendChild(area);
    maybeSpeakCue();
    maybeSpeakReveal();
  }

  function renderEnd() {
    const correctCount = S.records.filter((r) => r.result === "correct").length;
    const card = el("div", "card center pop-in");
    card.appendChild(el("p", "small dim", "セット結果"));
    const score = el("p", null, "");
    score.style.fontSize = "34px";
    score.style.fontWeight = "900";
    score.textContent = `${correctCount} / ${S.records.length} 問正解`;
    card.appendChild(score);
    if (isReview) card.appendChild(el("p", "small dim", "ぜんぶ復習の結果はマスター判定に影響しません"));
    else if (isSpaced) card.appendChild(el("p", "small dim", "正解した問題は次の復習日が先に延びました。間違えた問題はマスターが外れて、通常のセットで優先的に出ます"));
    body.appendChild(card);

    const missedSeen = new Set();
    const missed = [];
    for (const r of S.records) {
      if (r.result !== "correct" && !missedSeen.has(r.question.wordId)) {
        missedSeen.add(r.question.wordId);
        missed.push(r.question);
      }
    }
    if (missed.length > 0) {
      const recap = el("div", "card");
      recap.appendChild(el("h2", null, "間違えた問題の振り返り"));
      for (const mq of missed) {
        const item = el("div", "recap-item");
        if (isVocabDeck(mq.deck)) {
          item.appendChild(el("div", null, `${mq.prompt} ＝ ${mq.answer}`));
        } else {
          const p = el("div", null, mq.prompt);
          p.style.fontWeight = "700";
          item.appendChild(p);
          item.appendChild(el("div", "dim", `答え：${mq.answer}`));
        }
        const sp = isFillInDeck(mq.deck) ? completedSentence(mq) : englishCueSpeechText(mq.prompt);
        if (sp) {
          const row = el("div", "row-flex mt-s");
          row.appendChild(el("span", "grow small dim", sp !== mq.prompt ? sp : ""));
          row.appendChild(speakButton(sp, "en-US"));
          item.appendChild(row);
        }
        if (mq.imageAnswer) item.appendChild(wordImage(mq.imageAnswer, "答えの図"));
        recap.appendChild(item);
      }
      body.appendChild(recap);
    }
    const again = el("button", "btn-chunky btn-main", "もう1セット");
    again.addEventListener("click", () => {
      const fresh = cfg.rebuild();
      if (!fresh || fresh.length === 0) { nav({ name: "home", tab: "home" }); return; }
      cfg.questions = fresh;
      runSetSession(cfg);
    });
    body.appendChild(again);
    const home = el("button", "btn-soft btn-main", "ホームに戻る");
    home.style.marginTop = "10px";
    home.addEventListener("click", () => nav({ name: "home", tab: "home" }));
    body.appendChild(home);
  }

  renderQ();
}
function spellingDiff(correct, typed) {
  const span = el("span");
  [...correct].forEach((ch, i) => {
    const differs = i >= typed.length || typed[i]?.toLowerCase() !== ch.toLowerCase();
    span.appendChild(el("span", differs ? "diff-bad" : "", ch));
  });
  return span;
}

/* ================= 計算演習フロー ================= */
function runSolveSession(deck, mode) {
  const isReview = mode === "review";
  const isSpaced = mode === "spaced";
  const body = sessionShell(deck.name, mode === "weak" ? "苦手特訓" : mode === "spaced" ? "間隔復習" : mode === "review" ? "ぜんぶ復習" : "計算演習");
  const questions = buildSet(deck, mode, "solve", todayStr());
  if (questions.length === 0) {
    const c = el("div", "card center");
    c.appendChild(el("p", null, emptyMessage(mode, true)));
    body.appendChild(c);
    return;
  }
  const S = {
    idx: 0, hintOpen: false, subHintOpen: false, hintUsed: false,
    revealed: false, records: [], done: false, finished: false, undoableIdx: null,
  };
  const q = () => questions[S.idx];

  function grade(result) {
    const cur = q();
    if (!cur || !S.revealed || S.done) return;
    S.records.push({ question: cur, result, hintUsed: S.hintUsed });
    if (!isReview) {
      recordAnswer(deck, cur.item, {
        result, source: "set", hintUsed: S.hintUsed, spaced: isSpaced, answerFormat: "solve",
      });
      S.undoableIdx = S.idx;
    }
    if (S.idx + 1 < questions.length) {
      S.idx += 1;
      S.hintOpen = false; S.subHintOpen = false; S.hintUsed = false; S.revealed = false;
    } else {
      if (!S.finished) {
        S.finished = true;
        if (!isReview) finishSet(deck.id);
      }
      S.done = true;
    }
    renderQ();
  }
  function undoGrade() {
    if (S.undoableIdx === null) return;
    const r = undoLastAnswer(deck.id);
    if (!r.undone) return;
    S.records.pop();
    S.idx = S.undoableIdx;
    S.hintOpen = false; S.subHintOpen = false; S.hintUsed = false;
    S.revealed = true;
    S.done = false;
    S.undoableIdx = null;
    renderQ();
  }
  function renderQ() {
    body.innerHTML = "";
    if (S.done) {
      const correctCount = S.records.filter((r) => r.result === "correct").length;
      const card = el("div", "card center pop-in");
      card.appendChild(el("p", "small dim", "演習結果"));
      const score = el("p", null, `${correctCount} / ${S.records.length} 問できた`);
      score.style.fontSize = "30px";
      score.style.fontWeight = "900";
      card.appendChild(score);
      card.appendChild(el("p", "small dim", isReview
        ? "ぜんぶ復習の結果はマスター判定に影響しません"
        : isSpaced
          ? "できた問題は次の復習日が先に延びました。できなかった問題はマスターが外れて、通常のセットで優先的に出ます"
          : correctCount === S.records.length
            ? "全問解けた！この調子で続けよう"
            : "できなかった問題は次のセットで優先的に出ます"));
      body.appendChild(card);
      const missedSeen = new Set();
      const missed = [];
      for (const r of S.records) {
        if (r.result !== "correct" && !missedSeen.has(r.question.wordId)) {
          missedSeen.add(r.question.wordId);
          missed.push(r.question);
        }
      }
      if (missed.length > 0) {
        const recap = el("div", "card");
        recap.appendChild(el("h2", null, "できなかった問題の振り返り"));
        for (const mq of missed) {
          const item = el("div", "recap-item");
          const p = el("div", null, mq.prompt);
          p.style.fontWeight = "700";
          item.appendChild(p);
          item.appendChild(el("div", "dim", `答え：${mq.answer}`));
          if (mq.imageAnswer) item.appendChild(wordImage(mq.imageAnswer, "答えの図"));
          recap.appendChild(item);
        }
        body.appendChild(recap);
      }
      const again = el("button", "btn-chunky btn-main", "もう1セット");
      again.addEventListener("click", () => runSolveSession(deck, mode));
      body.appendChild(again);
      const home = el("button", "btn-soft btn-main", "ホームに戻る");
      home.style.marginTop = "10px";
      home.addEventListener("click", () => nav({ name: "home", tab: "home" }));
      body.appendChild(home);
      return;
    }
    const cur = q();
    body.appendChild(el("p", "small dim", `${S.idx + 1} / ${questions.length} 問目${isSpaced ? " ・ 間隔復習" : ""}${isReview ? " ・ ぜんぶ復習" : ""}`));
    const card = el("div", "card pop-in");
    card.appendChild(el("p", "q-prompt", cur.prompt));
    if (cur.imagePrompt) card.appendChild(wordImage(cur.imagePrompt, "問題の図"));
    const src = sourceLine(cur.source);
    if (src) card.appendChild(src);
    body.appendChild(card);

    const area = el("div", "mt");
    if (!S.revealed) {
      if (cur.hint) {
        const hintBtn = el("button", "btn-ghost btn-main", S.hintOpen ? "ヒントを閉じる" : "ヒント（公式を見る）");
        hintBtn.style.marginTop = "0";
        hintBtn.addEventListener("click", () => {
          S.hintOpen = !S.hintOpen;
          if (S.hintOpen) S.hintUsed = true;
          renderQ();
        });
        area.appendChild(hintBtn);
        if (S.hintOpen) {
          const hb = el("div", "answer-box formula", cur.hint);
          area.appendChild(hb);
          if (cur.hint2) {
            if (!S.subHintOpen) {
              const sub = el("button", "btn-soft btn-main", "記号の意味を見る");
              sub.style.marginTop = "10px";
              sub.addEventListener("click", () => {
                S.subHintOpen = true;
                S.hintUsed = true;
                renderQ();
              });
              area.appendChild(sub);
            } else {
              area.appendChild(symbolMeanings(cur.hint2));
            }
          }
        }
      }
      const revealBtn = el("button", "btn-chunky btn-main", "答え合わせ");
      revealBtn.addEventListener("click", () => { S.revealed = true; renderQ(); });
      area.appendChild(revealBtn);
    } else {
      const resBox = el("div", "card");
      resBox.style.marginTop = "0";
      resBox.appendChild(el("p", "small dim", deck.answerLabel));
      const ans = el("div", "answer-box formula", cur.answer);
      ans.style.marginTop = "6px";
      resBox.appendChild(ans);
      if (cur.imageAnswer) resBox.appendChild(wordImage(cur.imageAnswer, "答えの図"));
      if (cur.hint2) resBox.appendChild(symbolMeanings(cur.hint2));
      if (cur.explanation) resBox.appendChild(explanationBlock(cur.explanation));
      area.appendChild(resBox);
      const gRow = el("div", "grid2 mt");
      const okBtn = el("button", "btn-chunky", "できた");
      okBtn.style.padding = "14px";
      okBtn.addEventListener("click", () => grade("correct"));
      const ngBtn = el("button", "btn-danger-ghost", "できなかった");
      ngBtn.style.padding = "14px";
      ngBtn.addEventListener("click", () => grade("wrong"));
      gRow.appendChild(okBtn);
      gRow.appendChild(ngBtn);
      area.appendChild(gRow);
      if (S.hintUsed) area.appendChild(el("p", "small dim center mt-s", "ヒントを見たので、この「できた」はマスター判定に数えません"));
    }
    if (S.undoableIdx !== null && !S.done) {
      const u = el("button", "btn-soft btn-main", "さっきの採点を取り消す");
      u.style.marginTop = "10px";
      u.addEventListener("click", undoGrade);
      area.appendChild(u);
    }
    body.appendChild(area);
  }
  renderQ();
}

/* ================= 公式チェック ================= */
function runFormulaCheck(deck) {
  const body = sessionShell("公式チェック", deck.name);
  const questions = buildFormulaCheck(deck);
  if (questions.length === 0) {
    const c = el("div", "card center");
    c.appendChild(el("p", null, "このリストにはまだ問題がありません"));
    body.appendChild(c);
    return;
  }
  const S = {
    idx: 0, phase: "ask", records: [], requeue: new Map(),
    finished: false, lastResult: null,
  };
  const q = () => questions[S.idx];
  function grade(result) {
    if (S.phase !== "reveal-pre") return;
    const cur = q();
    S.lastResult = result;
    S.records.push({ question: cur, result });
    recordAnswer(deck, cur.item, { result, source: "set", answerFormat: "formula" });
    S.phase = "reveal";
    renderQ();
  }
  function undo() {
    const r = undoLastAnswer(deck.id);
    if (!r.undone) return;
    S.records.pop();
    S.lastResult = null;
    S.phase = "reveal-pre";
    renderQ();
  }
  function next() {
    const cur = q();
    const last = S.records[S.records.length - 1];
    if (last && last.question.wordId === cur.wordId && last.result !== "correct") {
      const used = S.requeue.get(cur.wordId) ?? 0;
      if (used < 2) {
        S.requeue.set(cur.wordId, used + 1);
        const insertAt = Math.min(S.idx + 3, questions.length);
        questions.splice(insertAt, 0, cur);
      }
    }
    if (S.idx + 1 < questions.length) {
      S.idx += 1;
      S.phase = "ask";
      S.lastResult = null;
      renderQ();
    } else {
      if (!S.finished) { S.finished = true; finishSet(deck.id); }
      S.phase = "done";
      renderQ();
    }
  }
  function renderQ() {
    body.innerHTML = "";
    if (S.phase === "done") {
      const correctCount = S.records.filter((r) => r.result === "correct").length;
      const card = el("div", "card center pop-in");
      card.appendChild(el("p", "small dim", "公式チェック結果"));
      const score = el("p", null, `${correctCount} / ${S.records.length} 問覚えてた`);
      score.style.fontSize = "30px";
      score.style.fontWeight = "900";
      card.appendChild(score);
      body.appendChild(card);
      const missedSeen = new Set();
      const missed = [];
      for (const r of S.records) {
        if (r.result !== "correct" && !missedSeen.has(r.question.wordId)) {
          missedSeen.add(r.question.wordId);
          missed.push(r.question);
        }
      }
      if (missed.length > 0) {
        const recap = el("div", "card");
        recap.appendChild(el("h2", null, "あいまい・忘れた公式の振り返り"));
        for (const mq of missed) {
          const item = el("div", "recap-item");
          item.appendChild(el("div", null, mq.prompt));
          const a = el("div", "formula", mq.answer);
          a.style.fontWeight = "800";
          item.appendChild(a);
          recap.appendChild(item);
        }
        body.appendChild(recap);
      }
      const again = el("button", "btn-chunky btn-main", "もう一度チェック");
      again.addEventListener("click", () => runFormulaCheck(deck));
      body.appendChild(again);
      const home = el("button", "btn-soft btn-main", "ホームに戻る");
      home.style.marginTop = "10px";
      home.addEventListener("click", () => nav({ name: "home", tab: "home" }));
      body.appendChild(home);
      return;
    }
    const cur = q();
    body.appendChild(el("p", "small dim", `${S.idx + 1} / ${questions.length} 問目`));
    const card = el("div", "card pop-in");
    card.appendChild(el("p", "q-prompt", cur.prompt));
    if (cur.imagePrompt) card.appendChild(wordImage(cur.imagePrompt, "問題の図"));
    const src = sourceLine(cur.source);
    if (src) card.appendChild(src);
    body.appendChild(card);
    const area = el("div", "mt");
    if (S.phase === "ask") {
      area.appendChild(el("p", "small dim center", "頭の中で（または紙に）公式を思い出してから、答え合わせを押してください"));
      const revealBtn = el("button", "btn-chunky btn-main", "答え合わせ");
      revealBtn.addEventListener("click", () => { S.phase = "reveal-pre"; renderQ(); });
      area.appendChild(revealBtn);
    } else {
      const resBox = el("div", "card");
      resBox.style.marginTop = "0";
      const ansRow = el("div", "row-flex");
      const ans = el("div", "answer-box formula grow", cur.answer);
      ans.style.marginTop = "0";
      ansRow.appendChild(ans);
      const reading = spokenText(cur.answer, cur.readingAnswer, loadSymbolSpeech());
      ansRow.appendChild(speakButton(reading, "ja-JP"));
      resBox.appendChild(ansRow);
      if (cur.imageAnswer) resBox.appendChild(wordImage(cur.imageAnswer, "答えの図"));
      if (cur.hint2) resBox.appendChild(symbolMeanings(cur.hint2));
      if (cur.explanation) resBox.appendChild(explanationBlock(cur.explanation));
      area.appendChild(resBox);
      if (S.phase === "reveal-pre") {
        const gRow = el("div", "grid2 mt");
        const okBtn = el("button", "btn-chunky", "覚えてた");
        okBtn.style.padding = "14px";
        okBtn.addEventListener("click", () => grade("correct"));
        const ngBtn = el("button", "btn-danger-ghost", "あいまい・忘れた");
        ngBtn.style.padding = "14px";
        ngBtn.addEventListener("click", () => grade("wrong"));
        gRow.appendChild(okBtn);
        gRow.appendChild(ngBtn);
        area.appendChild(gRow);
      } else {
        area.appendChild(el("p", S.lastResult === "correct" ? "result-ok center mt" : "result-ng center mt",
          S.lastResult === "correct" ? "⭕ 覚えてた" : "❌ あいまい・忘れた（セット内でもう一度出ます）"));
        const btnRow = el("div", "row-flex mt");
        const undoBtn = el("button", "btn-soft", "取り消す");
        undoBtn.style.padding = "12px 16px";
        undoBtn.addEventListener("click", undo);
        btnRow.appendChild(undoBtn);
        const nextBtn = el("button", "btn-chunky grow", S.idx + 1 < questions.length ? "次の公式へ" : "結果を見る");
        nextBtn.style.padding = "13px";
        nextBtn.addEventListener("click", next);
        btnRow.appendChild(nextBtn);
        area.appendChild(btnRow);
      }
    }
    body.appendChild(area);
  }
  renderQ();
}

/* ================= フラッシュカード ================= */
function runFlashcards(deck) {
  const today = todayStr();
  const body = sessionShell(deck.name, "フラッシュカード");
  const items = deck.items;
  if (items.length === 0) {
    const c = el("div", "card center");
    c.appendChild(el("p", null, "このリストにはまだ単語がありません"));
    body.appendChild(c);
    return;
  }
  const CHUNK = 20;
  const chunkCount = Math.ceil(items.length / CHUNK);
  const S = { chunk: 0, pos: 0, flipped: false, shuffleOn: false, order: null, markedPos: null, symbolSpeech: loadSymbolSpeech() };
  function displayItems() {
    if (S.order) return S.order;
    const slice = items.slice(S.chunk * CHUNK, (S.chunk + 1) * CHUNK);
    return slice;
  }
  function card() {
    const d = displayItems();
    return d[Math.min(S.pos, d.length - 1)];
  }
  function mark(result) {
    const cur = card();
    if (!cur || S.markedPos === S.pos) return;
    recordAnswer(deck, cur, { result, source: "card" });
    S.markedPos = S.pos;
    const d = displayItems();
    if (S.pos + 1 < d.length) {
      S.pos += 1;
      S.flipped = false;
    }
    renderC();
  }
  function undoMark() {
    if (S.markedPos === null) return;
    const r = undoLastAnswer(deck.id);
    if (!r.undone) return;
    S.pos = S.markedPos;
    S.markedPos = null;
    S.flipped = true;
    renderC();
  }
  function renderC() {
    body.innerHTML = "";
    const d = displayItems();
    const cur = card();
    if (chunkCount > 1) {
      const chips = el("div", "chips");
      for (let i = 0; i < chunkCount; i++) {
        const from = i * CHUNK + 1;
        const to = Math.min(items.length, (i + 1) * CHUNK);
        const chip = el("button", "chip" + (S.chunk === i && !S.order ? " on" : ""), `${from}〜${to}`);
        chip.addEventListener("click", () => {
          S.chunk = i; S.pos = 0; S.flipped = false; S.order = null; S.shuffleOn = false; S.markedPos = null;
          renderC();
        });
        chips.appendChild(chip);
      }
      body.appendChild(chips);
    }
    const ctrl = el("div", "row-flex mt-s");
    const shBtn = el("button", "chip" + (S.shuffleOn ? " on" : ""), "🔀 シャッフル");
    shBtn.addEventListener("click", () => {
      S.shuffleOn = !S.shuffleOn;
      S.order = S.shuffleOn ? shuffle(items.slice(S.chunk * CHUNK, (S.chunk + 1) * CHUNK)) : null;
      S.pos = 0; S.flipped = false; S.markedPos = null;
      renderC();
    });
    ctrl.appendChild(shBtn);
    const symLabel = el("label", "small dim row-flex");
    const symChk = document.createElement("input");
    symChk.type = "checkbox";
    symChk.checked = S.symbolSpeech;
    symChk.style.width = "18px"; symChk.style.height = "18px"; symChk.style.accentColor = "var(--accent)";
    symChk.addEventListener("change", () => {
      S.symbolSpeech = symChk.checked;
      saveSetting(SYMBOL_SPEECH_KEY, symChk.checked ? "on" : "off");
    });
    symLabel.appendChild(symChk);
    symLabel.appendChild(document.createTextNode("記号を説明して読む"));
    ctrl.appendChild(symLabel);
    if (hintCount(deck) === 0) {
      const ap = el("button", "chip", "🔊 自動で流す");
      ap.addEventListener("click", () => nav({ name: "autoplay", deckId: deck.id }));
      ctrl.appendChild(ap);
    }
    body.appendChild(ctrl);

    body.appendChild(el("p", "small dim mt", `${S.pos + 1} / ${d.length} 枚目 ・ ${deck.name}`));
    const cardEl = el("div", "card flashcard pop-in");
    if (cur.num != null) cardEl.appendChild(el("p", "q-num", `No.${cur.num}`));
    if (!S.flipped) {
      cardEl.appendChild(el("p", "fc-prompt", cur.prompt));
      if (cur.imagePrompt) cardEl.appendChild(wordImage(cur.imagePrompt, "図"));
      const spRow = el("div", "mt");
      const reading = spokenText(cur.prompt, cur.readingPrompt, S.symbolSpeech);
      const lang = isVocabDeck(deck) || deck.kind === "builtin" ? "en-US" : "ja-JP";
      spRow.appendChild(speakButton(reading, lang));
      cardEl.appendChild(spRow);
      cardEl.appendChild(el("p", "small dim mt", "タップで答えを見る"));
    } else {
      cardEl.appendChild(el("p", "fc-prompt", cur.prompt));
      const ans = el("p", "fc-answer", cur.answer);
      ans.style.color = "var(--accent-strong)";
      cardEl.appendChild(ans);
      if (cur.imageAnswer) cardEl.appendChild(wordImage(cur.imageAnswer, "図"));
      const spRow = el("div", "mt-s");
      const reading = spokenText(cur.answer, cur.readingAnswer, S.symbolSpeech);
      spRow.appendChild(speakButton(reading, "ja-JP"));
      cardEl.appendChild(spRow);
      const src = sourceLine(cur.source);
      if (src) cardEl.appendChild(src);
      if (cur.explanation) {
        const ex = explanationBlock(cur.explanation);
        ex.addEventListener("click", (e) => e.stopPropagation());
        cardEl.appendChild(ex);
      }
    }
    cardEl.addEventListener("click", () => {
      S.flipped = !S.flipped;
      renderC();
      /* 表面に戻ったら自動読み上げ（英語キューのみ） */
      if (!S.flipped && loadAutoRead()) {
        const text = englishCueSpeechText(cur.prompt);
        if (text) speakWithLang(text, "en-US", loadSpeechRate());
      }
    });
    body.appendChild(cardEl);
    const badgeRow = el("div", "center mt-s");
    badgeRow.appendChild(statusBadge(cur));
    if ((progOf(cur.id)?.wrongCount ?? 0) >= 8) {
      badgeRow.appendChild(document.createTextNode(" "));
      badgeRow.appendChild(el("span", "badge badge-leech", "要注意"));
    }
    body.appendChild(badgeRow);

    const navRow = el("div", "row-flex mt");
    const prev = el("button", "btn-soft", "← 前へ");
    prev.style.padding = "12px 16px";
    prev.disabled = S.pos === 0;
    prev.addEventListener("click", () => { S.pos = Math.max(0, S.pos - 1); S.flipped = false; S.markedPos = null; renderC(); });
    const nextB = el("button", "btn-soft", "次へ →");
    nextB.style.padding = "12px 16px";
    nextB.disabled = S.pos + 1 >= d.length;
    nextB.addEventListener("click", () => { S.pos = Math.min(d.length - 1, S.pos + 1); S.flipped = false; S.markedPos = null; renderC(); });
    navRow.appendChild(prev);
    navRow.appendChild(el("span", "grow"));
    navRow.appendChild(nextB);
    body.appendChild(navRow);

    if (S.flipped) {
      const mRow = el("div", "grid2 mt");
      const ok = el("button", "btn-chunky", "覚えた");
      ok.style.padding = "14px";
      ok.addEventListener("click", () => mark("correct"));
      const ng = el("button", "btn-danger-ghost", "まだ");
      ng.style.padding = "14px";
      ng.addEventListener("click", () => mark("unknown"));
      mRow.appendChild(ok);
      mRow.appendChild(ng);
      body.appendChild(mRow);
    }
    if (S.markedPos !== null) {
      const u = el("button", "btn-soft btn-main", "さっきの記録を取り消す");
      u.style.marginTop = "10px";
      u.addEventListener("click", undoMark);
      body.appendChild(u);
    }
  }
  renderC();
}

/* ================= 自動で流す ================= */
function runAutoPlay(deck) {
  const body = sessionShell(deck.name, "自動で流す（音声つき）");
  const S = {
    started: false, playing: false, index: 0, phase: "prompt",
    speed: "normal", readMeaning: true, loop: true, shuffleOn: false,
    finished: false, dead: false, timers: [],
  };
  let display = deck.items;
  const gapFor = () => (S.speed === "slow" ? 1000 : S.speed === "fast" ? 420 : 680);
  function later(fn, ms) {
    const t = window.setTimeout(() => { if (!S.dead) fn(); }, ms);
    S.timers.push(t);
  }
  function clearTimers() {
    for (const t of S.timers) window.clearTimeout(t);
    S.timers = [];
  }
  function step() {
    clearTimers();
    stopSpeaking();
    renderA();
    if (!S.started || !S.playing || S.finished) return;
    const cur = display[Math.min(S.index, display.length - 1)];
    if (!cur) return;
    const rawText = S.phase === "prompt" ? cur.prompt : S.readMeaning ? cur.answer : cur.prompt;
    const reading = S.phase === "prompt" || !S.readMeaning ? cur.readingPrompt : cur.readingAnswer;
    const text = spokenText(rawText, reading, loadSymbolSpeech());
    const shouldSpeak = S.phase === "prompt" || S.readMeaning || /[A-Za-z]/.test(cur.prompt);
    const lang = deck.kind === "builtin" && rawText === cur.prompt ? "en-US" : "ja-JP";
    const goNext = () => {
      if (S.phase === "prompt") {
        S.phase = "answer";
      } else if (S.index + 1 < display.length) {
        S.index += 1;
        S.phase = "prompt";
      } else if (S.loop) {
        S.index = 0;
        S.phase = "prompt";
      } else {
        S.finished = true;
        S.playing = false;
        stopSpeaking();
      }
      step();
    };
    later(() => {
      if (shouldSpeak) speakUntilEnd(text, lang, () => later(goNext, gapFor()));
      else later(goNext, gapFor() + 600);
    }, 280);
  }
  function renderA() {
    body.innerHTML = "";
    const card = el("div", "card center");
    card.appendChild(el("h2", null, "自動で流す（音声つき）"));
    card.appendChild(el("p", "small dim mt-s", "押さなくても次々進みます。復習・聞き流し専用で、回答は記録しません。"));
    if (!S.started) {
      const start = el("button", "btn-chunky btn-main", "▶ スタート");
      start.addEventListener("click", () => {
        S.started = true; S.playing = true; S.index = 0; S.phase = "prompt"; S.finished = false;
        step();
      });
      card.appendChild(start);
    } else if (S.finished) {
      card.appendChild(el("p", "mt", "最後まで流れました"));
      const again = el("button", "btn-chunky btn-main", "もう一度流す");
      again.addEventListener("click", () => {
        S.finished = false; S.playing = true; S.index = 0; S.phase = "prompt";
        step();
      });
      card.appendChild(again);
    } else {
      const cur = display[Math.min(S.index, display.length - 1)];
      card.appendChild(el("p", "small dim mt", `${S.index + 1} / ${display.length}`));
      const main = el("p", null, cur.prompt);
      main.style.fontSize = "26px";
      main.style.fontWeight = "900";
      main.style.marginTop = "14px";
      card.appendChild(main);
      if (S.phase === "prompt" && cur.imagePrompt) card.appendChild(wordImage(cur.imagePrompt, "図"));
      if (S.phase === "answer") {
        const ans = el("p", "pop-in", cur.answer);
        ans.style.fontSize = "21px";
        ans.style.fontWeight = "800";
        ans.style.color = "var(--accent-strong)";
        ans.style.marginTop = "10px";
        card.appendChild(ans);
        if (cur.imageAnswer) card.appendChild(wordImage(cur.imageAnswer, "図"));
        const src = sourceLine(cur.source);
        if (src) card.appendChild(src);
      }
      const toggle = el("button", "btn-chunky btn-main", S.playing ? "⏸ 一時停止" : "▶ 再開");
      toggle.addEventListener("click", () => {
        if (S.playing) {
          S.playing = false;
          clearTimers();
          stopSpeaking();
          renderA();
        } else {
          S.playing = true;
          step();
        }
      });
      card.appendChild(toggle);
    }
    body.appendChild(card);

    const settings = el("div", "card");
    settings.appendChild(el("h2", null, "設定"));
    const mkSeg = (label, options, current, onPick) => {
      const row = el("div", "mt-s");
      row.appendChild(el("p", "small dim", label));
      const seg = el("div", "seg");
      for (const [val, lab] of options) {
        const b = el("button", current === val ? "on" : "", lab);
        b.addEventListener("click", () => onPick(val));
        seg.appendChild(b);
      }
      row.appendChild(seg);
      return row;
    };
    settings.appendChild(mkSeg("速さ", [["slow", "ゆっくり"], ["normal", "ふつう"], ["fast", "はやい"]], S.speed, (v) => { S.speed = v; renderA(); }));
    settings.appendChild(mkSeg("意味の読み上げ", [["on", "する"], ["off", "しない"]], S.readMeaning ? "on" : "off", (v) => { S.readMeaning = v === "on"; renderA(); }));
    settings.appendChild(mkSeg("ループ", [["on", "する"], ["off", "しない"]], S.loop ? "on" : "off", (v) => { S.loop = v === "on"; renderA(); }));
    settings.appendChild(mkSeg("シャッフル", [["on", "する"], ["off", "しない"]], S.shuffleOn ? "on" : "off", (v) => {
      S.shuffleOn = v === "on";
      display = S.shuffleOn ? shuffle(deck.items) : deck.items;
      S.index = 0; S.phase = "prompt";
      if (S.playing) step(); else renderA();
    }));
    const symRow = el("label", "toggle-row");
    symRow.appendChild(el("span", null, "記号を説明して読む"));
    const symChk = document.createElement("input");
    symChk.type = "checkbox";
    symChk.checked = loadSymbolSpeech();
    symChk.addEventListener("change", () => saveSetting(SYMBOL_SPEECH_KEY, symChk.checked ? "on" : "off"));
    symRow.appendChild(symChk);
    settings.appendChild(symRow);
    body.appendChild(settings);
  }
  renderA();
  /* 画面を離れたら停止（nav() で stopSpeaking は呼ばれるが、タイマーも止める） */
  autoPlayCleanup = () => {
    S.dead = true;
    clearTimers();
    stopSpeaking();
  };
}
let autoPlayCleanup = null;

/* ================= カレンダー ================= */
let calState = { year: null, month: null, deckId: "all", selected: null };
function renderCalendar() {
  const today = todayStr();
  const now = new Date();
  if (calState.year === null) {
    calState.year = now.getFullYear();
    calState.month = now.getMonth() + 1;
  }
  const { year, month } = calState;
  const nodes = [];
  const card = el("div", "card");
  const head = el("div", "row-flex");
  const prev = el("button", "btn-soft", "←");
  prev.style.padding = "8px 14px";
  prev.addEventListener("click", () => {
    if (calState.month === 1) { calState.month = 12; calState.year -= 1; } else calState.month -= 1;
    calState.selected = null;
    render();
  });
  const title = el("div", "grow center");
  title.appendChild(el("strong", null, `${year}年${month}月`));
  const nextB = el("button", "btn-soft", "→");
  nextB.style.padding = "8px 14px";
  nextB.addEventListener("click", () => {
    if (calState.month === 12) { calState.month = 1; calState.year += 1; } else calState.month += 1;
    calState.selected = null;
    render();
  });
  head.appendChild(prev);
  head.appendChild(title);
  head.appendChild(nextB);
  card.appendChild(head);

  const sel = el("select", "deck-select mt-s");
  const optAll = el("option", null, "全部のデッキ");
  optAll.value = "all";
  sel.appendChild(optAll);
  for (const d of allDecks()) {
    const o = el("option", null, d.name);
    o.value = String(d.id);
    sel.appendChild(o);
  }
  sel.value = calState.deckId;
  sel.addEventListener("change", () => { calState.deckId = sel.value; calState.selected = null; render(); });
  card.appendChild(sel);

  /* 月次集計 */
  const prefix = `${year}-${String(month).padStart(2, "0")}-`;
  const byDate = new Map();
  let totalQuestions = 0, totalSets = 0;
  for (const [deckId, byDeck] of Object.entries(store.activity)) {
    if (calState.deckId !== "all" && deckId !== calState.deckId) continue;
    for (const [date, a] of Object.entries(byDeck)) {
      totalQuestions += a.questions;
      totalSets += a.sets;
      if (!date.startsWith(prefix)) continue;
      const cur = byDate.get(date) || { sets: 0, questions: 0, correct: 0 };
      cur.sets += a.sets; cur.questions += a.questions; cur.correct += a.correct;
      byDate.set(date, cur);
    }
  }
  /* 全デッキ合計の累計（フィルター時はそのデッキ分） */
  const streak = computeStreak(today);
  const monthDays = [...byDate.values()].filter((d) => d.questions > 0).length;
  const monthQuestions = [...byDate.values()].reduce((s, d) => s + d.questions, 0);
  const statsRow = el("div", "grid3 mt");
  const mk = (v, k) => {
    const b = el("div", "stat-box");
    b.appendChild(el("div", "v", String(v)));
    b.appendChild(el("div", "k", k));
    return b;
  };
  statsRow.appendChild(mk(`🔥${streak}`, "連続日数"));
  statsRow.appendChild(mk(monthDays, "今月の勉強日"));
  statsRow.appendChild(mk(monthQuestions, "今月の問題数"));
  card.appendChild(statsRow);
  card.appendChild(el("p", "small dim center mt-s", `これまで ${totalSets} セット ・ ${totalQuestions} 問`));

  const level = (q) => (q <= 0 ? 0 : q < 5 ? 1 : q < 10 ? 2 : q < 20 ? 3 : 4);
  const levelBg = [
    "transparent",
    "color-mix(in srgb, var(--accent) 22%, transparent)",
    "color-mix(in srgb, var(--accent) 45%, transparent)",
    "color-mix(in srgb, var(--accent) 72%, transparent)",
    "var(--accent)",
  ];
  const grid = el("div", "cal-grid");
  for (const dow of ["日", "月", "火", "水", "木", "金", "土"]) grid.appendChild(el("div", "cal-dow", dow));
  const first = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();
  for (let i = 0; i < first.getDay(); i++) grid.appendChild(el("div"));
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const info = byDate.get(date);
    const qn = info?.questions ?? 0;
    const cell = el("button", "cal-day" + (date === today ? " today" : "") + (calState.selected === date ? " sel" : ""));
    cell.style.background = levelBg[level(qn)];
    if (level(qn) === 4) cell.style.color = "#fff";
    cell.appendChild(document.createTextNode(String(d)));
    if (qn > 0) cell.appendChild(el("span", "q", `${qn}問`));
    cell.addEventListener("click", () => { calState.selected = date; render(); });
    grid.appendChild(cell);
  }
  card.appendChild(grid);

  if (calState.selected) {
    const info = byDate.get(calState.selected);
    const detail = el("div", "note-box");
    if (info && (info.questions > 0 || info.sets > 0)) {
      detail.textContent = `${calState.selected}：${info.sets}セット ・ ${info.questions}問 ・ 正解 ${info.correct}問（${info.questions > 0 ? Math.round((info.correct / info.questions) * 100) : 0}%）`;
    } else {
      detail.textContent = `${calState.selected}：記録なし`;
    }
    card.appendChild(detail);
  }
  nodes.push(card);
  shell("calendar", nodes);
}

/* ================= リスト（単語一覧＋デッキ管理） ================= */
let listState = { deckId: null };
function renderList() {
  const today = todayStr();
  const decks = allDecks();
  let deck = decks.find((d) => String(d.id) === String(listState.deckId)) || decks[0] || null;
  const nodes = [];

  const manage = el("div", "card");
  manage.appendChild(el("h2", null, "デッキを追加"));
  manage.appendChild(el("p", "small dim mt-s", "1行に1問、「問題（空白かタブ）答え」の形で貼り付けてください。先頭に番号だけの列があれば番号として取り込みます。「問題：答え」のコロン区切りもOKです。"));
  const nameInput = document.createElement("input");
  nameInput.className = "typed";
  nameInput.placeholder = "デッキ名（例：数学Ⅱ 用語）";
  nameInput.style.marginTop = "10px";
  manage.appendChild(nameInput);
  const textArea = document.createElement("textarea");
  textArea.className = "typed";
  textArea.rows = 6;
  textArea.placeholder = "例）\n対数 log の定義\ty = log_a x は a^y = x のこと\napple りんご";
  textArea.style.marginTop = "8px";
  manage.appendChild(textArea);
  const dirSeg = el("div", "seg mt-s");
  let newDir = "prompt";
  const mkDir = (id, label) => {
    const b = el("button", newDir === id ? "on" : "", label);
    b.addEventListener("click", () => {
      newDir = id;
      for (const x of dirSeg.children) x.classList.remove("on");
      b.classList.add("on");
    });
    return b;
  };
  dirSeg.appendChild(mkDir("prompt", "書く：答えを見て問題を書く（単語向け）"));
  dirSeg.appendChild(mkDir("answer", "書く：問題を見て答えを書く（問題向け）"));
  manage.appendChild(dirSeg);
  const addMsg = el("p", "small mt-s", "");
  const addBtn = el("button", "btn-chunky btn-main", "この内容でデッキを作る");
  addBtn.style.marginTop = "10px";
  addBtn.addEventListener("click", () => {
    const name = nameInput.value.trim();
    if (!name) { addMsg.textContent = "デッキ名を入れてください"; return; }
    const parsed = parsePastedDeck(textArea.value);
    if (parsed.length === 0) { addMsg.textContent = "読み取れる行がありませんでした（1行に「問題 答え」が必要です）"; return; }
    const id = `u${Date.now()}`;
    const nd = {
      id, name, kind: "custom", promptLabel: "問題", answerLabel: "答え",
      writeDirection: newDir,
      items: parsed.map((p, i) => ({
        id: `${id}-${i + 1}`, num: p.num, prompt: p.prompt, answer: p.answer,
        hint: null, hint2: null, source: "自分で追加", explanation: null,
        readingPrompt: null, readingAnswer: null, category: null, kind: null,
        distractors: null, imagePrompt: null, imageAnswer: null,
      })),
    };
    userDecks.push(nd);
    saveUserDecks();
    listState.deckId = id;
    nav({ name: "home", tab: "list" });
  });
  manage.appendChild(addBtn);
  manage.appendChild(addMsg);

  const jsonRow = el("div", "mt");
  jsonRow.appendChild(el("p", "small dim", "JSONファイルからデッキを取り込む（{\"name\":…, \"items\":[{\"prompt\":…, \"answer\":…}, …]} 形式、または問題の配列）"));
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".json,application/json";
  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    f.text().then((text) => {
      try {
        const parsed = importDeckJson(JSON.parse(text));
        if (!parsed) { addMsg.textContent = "JSONの形が読み取れませんでした"; return; }
        userDecks.push(parsed);
        saveUserDecks();
        listState.deckId = parsed.id;
        nav({ name: "home", tab: "list" });
      } catch {
        addMsg.textContent = "JSONの読み込みに失敗しました";
      }
    });
  });
  jsonRow.appendChild(fileInput);
  manage.appendChild(jsonRow);
  nodes.push(manage);

  /* 進捗のエクスポート/インポート */
  const prog = el("div", "card");
  prog.appendChild(el("h2", null, "進捗データ"));
  prog.appendChild(el("p", "small dim mt-s", "進捗はこのブラウザに保存されています。別の端末へ移すときは書き出して読み込んでください。"));
  const expBtn = el("button", "btn-soft btn-main", "進捗を書き出す（JSON）");
  expBtn.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(store, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `benkyou-progress-${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  prog.appendChild(expBtn);
  const impInput = document.createElement("input");
  impInput.type = "file";
  impInput.accept = ".json,application/json";
  impInput.style.marginTop = "10px";
  impInput.addEventListener("change", () => {
    const f = impInput.files?.[0];
    if (!f) return;
    f.text().then((text) => {
      try {
        const v = JSON.parse(text);
        if (v && v.v === 1 && v.prog && v.activity) {
          if (confirm("今の進捗を、読み込んだ内容で置き換えます。よろしいですか？")) {
            store = { ...emptyStore(), ...v };
            saveStore();
            nav({ name: "home", tab: "list" });
          }
        }
      } catch {}
    });
  });
  prog.appendChild(impInput);
  nodes.push(prog);

  if (!deck) {
    shell("list", nodes);
    return;
  }
  /* デッキ選択＋単語一覧 */
  const listCard = el("div", "card");
  const sel = el("select", "deck-select");
  for (const d of decks) {
    const o = el("option", null, `${d.name}（${d.items.length}）`);
    o.value = String(d.id);
    if (String(d.id) === String(deck.id)) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener("change", () => { listState.deckId = sel.value; render(); });
  listCard.appendChild(sel);
  const st = deckStats(deck, today);
  listCard.appendChild(el("p", "small dim mt-s", `マスター ${st.mastered} ・ 学習中 ${st.learning} ・ 未学習 ${st.unseen} ・ 苦手 ${st.weak}`));
  const vocab = isVocabDeck(deck);
  for (const item of deck.items) {
    const row = el("div", "word-row");
    const top = el("div", "row-flex");
    const texts = el("div", "grow");
    const wp = el("span", "wp", `${item.num != null ? `${item.num}. ` : ""}${item.prompt}`);
    texts.appendChild(wp);
    texts.appendChild(document.createTextNode("　"));
    texts.appendChild(el("span", "wa", item.answer));
    top.appendChild(texts);
    if (vocab) top.appendChild(speakButton(item.prompt, "en-US"));
    top.appendChild(statusBadge(item));
    row.appendChild(top);
    const p = progOf(item.id);
    const meta = [];
    if (item.source) meta.push(`出典：${formatSource(item.source)}`);
    if (p && p.wrongCount > 0) meta.push(`間違い ${p.wrongCount}回`);
    if (p && p.status === "mastered" && p.nextReviewDate) meta.push(`次回復習 ${p.nextReviewDate}`);
    if (meta.length > 0) row.appendChild(el("p", "small dim", meta.join(" ・ ")));
    if (p && p.wrongCount >= 8) {
      const b = el("span", "badge badge-leech", "要注意");
      b.style.marginTop = "4px";
      row.appendChild(b);
    }
    listCard.appendChild(row);
  }
  if (!deck.builtin) {
    const del = el("button", "btn-danger-ghost btn-main", "この追加デッキを削除");
    del.addEventListener("click", () => {
      if (!confirm(`「${deck.name}」とその進捗を削除します。よろしいですか？`)) return;
      userDecks = userDecks.filter((d) => String(d.id) !== String(deck.id));
      saveUserDecks();
      for (const item of deck.items) delete store.prog[String(item.id)];
      delete store.activity[String(deck.id)];
      delete store.laps[String(deck.id)];
      saveStore();
      listState.deckId = null;
      nav({ name: "home", tab: "list" });
    });
    listCard.appendChild(del);
  }
  nodes.push(listCard);
  shell("list", nodes);
}
function parsePastedDeck(text) {
  const parsed = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\t|\s{2,}|[：:]/).length > 1
      ? line.split(/\t|\s{2,}|[：:]/)
      : line.split(/\s+/);
    const cleaned = parts.map((p) => p.trim()).filter(Boolean);
    let num = null;
    let rest = cleaned;
    const first = cleaned[0];
    if (first && /^\d+$/.test(first) && cleaned.length >= 3) {
      num = Number(first);
      rest = cleaned.slice(1);
    }
    const prompt = rest[0];
    const answer = rest.slice(1).join(" ");
    if (prompt && answer) parsed.push({ num, prompt, answer });
    if (parsed.length >= 2000) break;
  }
  return parsed;
}
function importDeckJson(json) {
  let name = "読み込んだデッキ";
  let rawItems = null;
  let writeDirection = "prompt";
  if (Array.isArray(json)) {
    rawItems = json;
  } else if (json && Array.isArray(json.items)) {
    name = typeof json.name === "string" && json.name ? json.name : name;
    rawItems = json.items;
    if (json.writeDirection === "answer" || json.writeDirection === "prompt") writeDirection = json.writeDirection;
  }
  if (!rawItems) return null;
  const id = `u${Date.now()}`;
  const items = [];
  rawItems.forEach((r, i) => {
    if (!r || typeof r.prompt !== "string" || typeof r.answer !== "string") return;
    if (!r.prompt || !r.answer) return;
    items.push({
      id: `${id}-${i + 1}`,
      num: typeof r.num === "number" ? r.num : null,
      prompt: r.prompt, answer: r.answer,
      hint: r.hint ?? null, hint2: r.hint2 ?? null,
      source: r.source ?? "自分で追加", explanation: r.explanation ?? null,
      readingPrompt: r.readingPrompt ?? null, readingAnswer: r.readingAnswer ?? null,
      category: r.category ?? null, kind: r.kind ?? null,
      distractors: Array.isArray(r.distractors) ? r.distractors : null,
      imagePrompt: null, imageAnswer: null,
    });
  });
  if (items.length === 0) return null;
  return {
    id, name, kind: "custom", promptLabel: "問題", answerLabel: "答え",
    writeDirection, items,
  };
}

/* ================= ルーター ================= */
function render() {
  if (view.name === "home") {
    if (view.tab === "cards") {
      const deck = getDeck(homeState.deckId) || allDecks()[0];
      if (deck) { runFlashcards(deck); return; }
      shell("cards", [el("p", "card center dim", "リストがありません")]);
      return;
    }
    if (view.tab === "calendar") { renderCalendar(); return; }
    if (view.tab === "list") { renderList(); return; }
    renderHome();
    return;
  }
  if (view.name === "set") {
    const deck = getDeck(view.deckId);
    if (!deck) { nav({ name: "home", tab: "home" }); return; }
    const mode = view.mode, format = view.format;
    runSetSession({
      title: deck.name,
      sub: mode === "weak" ? "苦手特訓" : mode === "spaced" ? "間隔復習" : mode === "review" ? "ぜんぶ復習" : "今日の5問",
      mode, format,
      questions: buildSet(deck, mode, format, todayStr()),
      rebuild: () => buildSet(deck, mode, format, todayStr()),
    });
    return;
  }
  if (view.name === "subjectSet") {
    const subject = RAW.subjects.find((s) => s.key === view.subjectKey);
    if (!subject) { nav({ name: "home", tab: "home" }); return; }
    const mode = view.mode, format = view.format;
    runSetSession({
      title: `${subject.name} まとめ勉強`,
      sub: mode === "weak" ? "苦手特訓" : mode === "spaced" ? "間隔復習" : "5問セット",
      mode, format: null, subDeckLabel: true,
      questions: buildSubjectSet(subject, mode, format, todayStr()),
      rebuild: () => buildSubjectSet(subject, mode, format, todayStr()),
    });
    return;
  }
  if (view.name === "solve") {
    const deck = getDeck(view.deckId);
    if (!deck) { nav({ name: "home", tab: "home" }); return; }
    runSolveSession(deck, view.mode);
    return;
  }
  if (view.name === "formula") {
    const deck = getDeck(view.deckId);
    if (!deck) { nav({ name: "home", tab: "home" }); return; }
    runFormulaCheck(deck);
    return;
  }
  if (view.name === "autoplay") {
    const deck = getDeck(view.deckId);
    if (!deck) { nav({ name: "home", tab: "home" }); return; }
    runAutoPlay(deck);
    return;
  }
  renderHome();
}
render();
