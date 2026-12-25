/* 起動・ホーム・練習モード・ルームの作成と入室。Firebaseの設定もここ。 */

i18nGames();   // ゲームの名前と説明を、選んだ言語で出すようにする(i18n.js)

/* ===== ここを自分のFirebaseの値に書き換える ===== */
const firebaseConfig = {
  apiKey: "AIzaSyBxf-38qXL-cUFIdJFd_x0JCJyXlHOKZHE",
  authDomain: "labyrinth-game-bc5aa.firebaseapp.com",
  databaseURL: "https://labyrinth-game-bc5aa-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "labyrinth-game-bc5aa",
  storageBucket: "labyrinth-game-bc5aa.firebasestorage.app",
  messagingSenderId: "534431752677",
  appId: "1:534431752677:web:677413dac8ba95b0e50f0c",
  measurementId: "G-4E4V3WDX6R"
};
/* ================================================ */

/* App Check(reCAPTCHA Enterprise)のサイトキー。公開して大丈夫なもの。
   「このサイトのページから来たアクセスか」を Firebase が確かめるのに使う */
const APP_CHECK_SITE_KEY = '6LfFffwtAAAAAKMoDAtqJDlgLK720RWBuBENti2t';

const MAX_PLAYERS = 8;
// 順位ポイント(v=34〜): 1位10点・最下位1点、そのあいだは人数で均等に分ける(四捨五入)。
// 2人 10/1、4人 10/7/4/1、8人 10/9/7/6/5/4/2/1。失敗・未提出は0点(battle.js の rankGame)
function rankPoints(rank, n) {
  if (n <= 1) return 10;
  return 1 + Math.round(9 * (n - rank) / (n - 1));
}
const COUNTDOWN_MS = 5000;
const $ = s => document.querySelector(s);
const $app = document.getElementById('app');
const h = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const setApp = html => { $app.innerHTML = html; setPlaying(false); guardBack(); };
/* ゲーム中(説明〜終了)だけ、ページを画面の高さに固定する(index.html の html.playing) */
function setPlaying(on) { document.documentElement.classList.toggle('playing', !!on); }
let stageLabel = '';   // 説明画面の見出しの上に小さく出す文字(「ラウンド 3/10」など)。練習は空
/* 戻るボタンの確認(backguard.js)。ルームの中: 対戦中は「ゲームをやめますか？」、それ以外は「ルームから出ますか？」(どちらも、はいでルームを出る)。
   ルームの外は「ホームに戻りますか？」。練習のゲーム中は startPractice で「ゲームをやめますか？」にする */
function guardBack() {
  if (!window.BackGuard) return;
  if (roomId && room) BackGuard.set(room.phase === 'playing' ? 'game' : 'room', () => leaveRoom(true));
  else BackGuard.set('home');
}

let db = null, offset = 0, pid = '', myName = '';
let roomId = null, room = null, roomRef = null, roomCb = null, adminTimer = null;
let viewKey = '', roundState = null, timers = [], busy = false;

const serverNow = () => Date.now() + offset;
const getRes = i => (room && room.results && room.results['g' + i]) || {};
/* game.result(要素, データ) があるゲームだけ、結果の欄に絵を描かせる。失敗してもその画面は壊さない */
const callResult = (g, el, data, size) => { try { g.result(el, data, size); } catch (e) { console.error(e); } };
const getExtra = i => (room && room.extras && room.extras['g' + i]) || {};
/* 結果画面が出た直後0.7秒は、ボタンを押しても動かない(指が触れたままの誤タップ対策) */
let guardUntil = 0;
const guarded = fn => () => { if (Date.now() < guardUntil) return; fn(); };

function toast(t) {
  const el = $('#toast'); el.textContent = t; el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 1500);
}
function clearTimers() { timers.forEach(t => { clearTimeout(t); clearInterval(t); }); timers = []; }

/* ゲームが終わったら「終了!」を少し見せてから、記録の画面に進む(全ゲーム共通)
   fn は本当の提出(battle.js の submit や、練習モードの結果)。2回目以降の呼び出しは無視する */
const END_SHOW_MS = 1000;
function withEndShow(stage, fn) {
  let fired = false;
  return (v, x) => {
    if (fired) return;
    fired = true;
    if (stage) {
      stage.style.position = 'relative';
      const ov = document.createElement('div');
      ov.style.cssText = 'position:absolute;inset:0;z-index:5;display:flex;align-items:center;justify-content:center;background:rgba(20,8,2,0.35);touch-action:none';
      ov.innerHTML = '<div style="font-size:56px;font-weight:800;color:#ffcc33;text-shadow:0 2px 12px #000">' + T('終了!') + '</div>';
      ov.addEventListener('pointerdown', ev => ev.preventDefault());   // 終わったあとの誤タップを止める
      stage.appendChild(ov);
    }
    timers.push(setTimeout(() => fn(v, x), END_SHOW_MS));
  };
}

/* iPhone(Safari)で、同じ場所をすばやく2回タップすると画面が拡大されるのを止める。
   ゲーム中の画面(.stage)の中だけ。ゲームの操作は pointerdown で受けているので、遊び方は変わらない */
let lastTouchEnd = 0;
document.addEventListener('touchend', ev => {
  const now = Date.now();
  if (now - lastTouchEnd <= 350 && ev.target.closest && ev.target.closest('.stage')) ev.preventDefault();
  lastTouchEnd = now;
}, { passive: false });
document.addEventListener('dblclick', ev => { if (ev.target.closest && ev.target.closest('.stage')) ev.preventDefault(); }, { passive: false });

/* ---------- タイトルホルダー(サイト全体で、ゲームごとの最高記録を1人分) ----------
   ルームで遊んだ記録だけ数える(練習モードは数えない)。失敗(isMiss)は数えない。同じ記録なら先に出した人のまま。
   比べる値は game.rec(v, x) があればそれ(カレーの%など)、なければ v。表示は game.recFmt があればそれ、なければ game.fmt */
const RECORD_PATH = 'minigame-records';
let records = {};
const recValue = (g, v, x) => (g.rec ? g.rec(v, x) : v);
const recText = (g, r) => { try { return g.recFmt ? g.recFmt(r.v, r.x || undefined) : g.fmt(r.v, r.x || undefined); } catch (e) { return ''; } };
/* カウントダウン画面に出す1行 */
/* タイトルホルダーを取れるのは、アーケード・フルパーティで、ルームに2人以上いるときだけ(1人でのタイトル狙いを防ぐ) */
function titleOk() {
  return !!(room && room.config && (room.config.mode === 'arcade' || room.config.mode === 'full') && room.players && Object.keys(room.players).length >= 2);
}
function titleHtml(game) {
  if (!db) return '';
  const note = titleOk() ? '' : '<div style="font-size:12px;color:#dcc7ac;margin-top:2px">' + T('ここではタイトルは取れません(アーケード・フルパーティで2人以上のときだけ)') + '</div>';
  const r = records[game.id];
  const body = r && typeof r.v === 'number'
    ? `<b style="color:#f2f4ff">${h(r.name || '???')}</b>(${h(recText(game, r))})`
    : T('まだいない! 最初の記録を出そう');
  return `<div style="margin:0 0 12px;padding:8px 12px;border-radius:10px;background:rgba(255,204,51,0.12);color:#ffcc33;font-size:15px">👑 ${T('タイトルホルダー')}: ${body}${note}</div>`;
}
/* 記録を出したら呼ぶ。いまの記録より良ければ書きかえる(2人同時でも、良いほうが残る) */
function tryRecord(game, v, x, roundKey, onNew) {
  if (!db || game.isMiss(v) || !titleOk()) return;
  const r = recValue(game, v, x);
  if (typeof r !== 'number' || !isFinite(r)) return;
  // s は「大きいほど良い」にそろえた値(ルールで「良くなるときだけ書ける」をチェックするのに使う)
  const s = game.lowerBetter ? -r : r;
  db.ref(RECORD_PATH + '/' + game.id).transaction(cur => {
    const cs = cur ? (typeof cur.s === 'number' ? cur.s : typeof cur.r === 'number' ? (game.lowerBetter ? -cur.r : cur.r) : null) : null;
    if (cs !== null && !(s > cs)) return;   // 記録更新ならず(書かない)
    return { name: String(myName).slice(0, 20), pid, v, x: x === undefined ? null : x, r, s, room: roomId, rk: roundKey, at: Date.now() };
  }, (err, committed) => { if (!err && committed && onNew) onNew(); }, false);
}
/* このラウンドで新記録を出した人か(結果画面の印用) */
function isNewTitle(game, id, roundKey) {
  const r = records[game.id];
  return !!(r && r.pid === id && r.room === roomId && r.rk === roundKey);
}

/* ---------- 起動 ---------- */
function init() {
  pid = localStorage.getItem('pid');
  if (!pid) { pid = 'p' + Math.random().toString(36).slice(2, 10); localStorage.setItem('pid', pid); }
  myName = localStorage.getItem('name') || '';

  if (typeof firebase === 'undefined') {
    setApp('<h1>' + T('読み込みエラー') + '</h1><div class="card">' + T('Firebaseを読み込めませんでした。通信状況を確認して、ページを再読み込みしてね。') + '</div>');
    return;
  }
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey === 'YOUR_API_KEY') {
    setApp('<h1>設定が必要です</h1><div class="card">index.html の一番上にある <b>firebaseConfig</b> を、自分のFirebaseプロジェクトの値に書き換えてね。<br><br>(READMEに手順あり)</div>');
    return;
  }
  firebase.initializeApp(firebaseConfig);
  // App Check: このサイトから来たアクセスだと証明する(失敗してもゲームは続ける)
  try { firebase.appCheck().activate(new firebase.appCheck.ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY), true); }
  catch (e) { console.warn('App Check', e); }
  db = firebase.database();
  db.ref('.info/serverTimeOffset').on('value', s => { offset = s.val() || 0; });
  // タイトルホルダー(ゲームごとの最高記録)をいつも最新で持っておく
  db.ref(RECORD_PATH).on('value', s => {
    records = s.val() || {};
    if (room && room.phase === 'roundResult' && viewKey === 'roundResult') renderRoundResult();   // 新記録の印を出し直す
    if (!room && $('#titles')) $('#titles').innerHTML = titlesListHtml();   // タイトルホルダー一覧を見ているときは、その場で新しくする
  }, () => {});

  // 見えない匿名ログイン。ログインのID(uid)を、そのままプレイヤーのID(pid)にする。
  // データベースのルールで「自分のデータしか書けない」をチェックするのに使う
  setApp('<h1 class="logo">Party-Arcade</h1><div class="card center sub">' + T('接続中…') + '</div>');
  let started = false;
  const go = () => { if (started) return; started = true; localStorage.setItem('pid', pid); startup(); };
  try {
    firebase.auth().signInAnonymously()
      .then(c => { if (c && c.user && c.user.uid) pid = c.user.uid; })
      .catch(e => console.warn('ログインできませんでした', e))
      .then(go);
  } catch (e) { console.warn('ログインできませんでした', e); go(); }
  setTimeout(go, 8000);                         // 通信が遅くても、いつまでも待たない
}

/* ログインのあと: 前にいたルームがあれば戻る、なければホームへ */
function startup() {
  const saved = localStorage.getItem('room');
  if (saved) {
    db.ref('minigame-rooms/' + saved).once('value').then(s => {
      const r = s.val();
      if (r && r.players && r.players[pid]) enterRoom(saved);
      else { localStorage.removeItem('room'); renderHome(); }
    }).catch(() => renderHome());
  } else renderHome();
}

/* ---------- ホーム ---------- */
function renderHome(msg) {
  setApp(`
    <h1 class="logo">Party-Arcade</h1>
    ${langSwitchHtml()}
    <div class="card">
      <label>${T('なまえ')}</label>
      <input id="name" maxlength="10" placeholder="${T('なまえを入力')}" value="${h(myName)}">
    </div>
    <div class="card">
      <button class="btn" id="create">${T('ルームを作る(管理者になる)')}</button>
    </div>
    <div class="card">
      <label>${T('ルームID')}</label>
      <input id="rid" inputmode="numeric" maxlength="4" placeholder="${T('4けたの数字')}" value="${(localStorage.getItem('room-last') || '').replace(/\D/g, '')}">
      <button class="btn sub" id="join">${T('入室する')}</button>
    </div>
    <div class="card">
      <button class="btn sub" id="practice">${T('練習モード(1人で遊ぶ)')}</button>
      <button class="btn sub" id="titlesBtn">👑 ${T('タイトルホルダー一覧')}</button>
    </div>
    <div class="msg" id="msg">${h(msg || '')}</div>
    <div class="about"><h2>${T("Party-Arcade とは")}</h2><p>${T("最大8人で、15種類のミニゲームでポイントを競うパーティーゲームです。反射神経・感覚・記憶力と、ゲームごとに得意な人がちがうので、最後まで誰が勝つかわかりません。ひとりで練習もできます。")}</p><p><a href="${sitePath('/howto-party-arcade.html')}">${T('📖 遊び方を見る →')}</a></p></div>
    <p class="center" style="font-size:13px;margin:4px 0"><a href="${sitePath('/')}" style="color:#dcc7ac">${T("Muddy's Games トップ")}</a> ・ <a href="${sitePath('/privacy.html')}" style="color:#dcc7ac">${T('プライバシーポリシー')}</a></p>`);
  // 言語の切りかえ: 入力中のなまえは残したまま、画面を作り直す
  langSwitchInit(() => { const n = $('#name'); if (n) myName = n.value; renderHome(msg); });
  $('#create').onclick = createRoom;
  $('#join').onclick = joinRoom;
  $('#practice').onclick = renderPractice;
  $('#titlesBtn').onclick = renderTitles;
}

/* ---------- タイトルホルダー一覧(ホームから見る。全ゲームの最高記録) ---------- */
function titlesListHtml() {
  return GAMES.map(g => {
    const r = records[g.id], has = r && typeof r.v === 'number';
    let date = '';
    if (has && r.at) { try { date = new Date(r.at).toLocaleDateString(LANG); } catch (e) { } }
    return `<div class="rk" style="flex-direction:column;align-items:stretch;gap:2px">
      <div style="font-weight:700">${h(g.title)}</div>
      ${has
        ? `<div style="display:flex;gap:8px;align-items:baseline"><span class="nm" style="color:#ffcc33">👑 ${h(r.name || '???')}</span><span class="val">${h(recText(g, r))}</span></div>${date ? `<div class="detail">${h(date)}</div>` : ''}`
        : `<div class="sub">${T('まだいない! 最初の記録を出そう')}</div>`}
    </div>`;
  }).join('');
}
function renderTitles() {
  clearTimers();
  setApp(`
    <h1>👑 ${T('タイトルホルダー一覧')}</h1>
    <div class="sub" style="margin:-4px 0 10px">${T('ゲームごとの、これまででいちばん良い記録です(アーケード・フルパーティで2人以上で遊んだ記録だけ)')}</div>
    <div class="card" id="titles" style="gap:8px">${titlesListHtml()}</div>
    <button class="btn ghost" id="back" style="margin-top:12px">${T('ホームに戻る')}</button>`);
  $('#back').onclick = () => renderHome();
}

/* ---------- ドラムロール ----------
   縦リストを指で回して、真ん中に来たものを選ぶ。
   ゲーム選び(ソロゲームの設定・練習モード、5行・説明あり)と、ラウンド数(アーケードの設定、3行)で使う。 */
const PICK_H = 46; // 1行の高さ(CSSの .pick-item と同じ)
/* labels: 並べる文字 / idx: 最初に真ん中にする番号 / rows: 見える行数(5 か 3) / withDesc: 下に説明欄を出す */
function drumHtml(id, labels, idx, enabled, rows, withDesc) {
  const pad = PICK_H * (rows - 1) / 2;
  idx = Math.max(0, Math.min(labels.length - 1, idx | 0));
  return `<div class="pick${rows === 3 ? ' r3' : ''}"><div class="pick-win"></div>
    <div class="pick-list${enabled ? '' : ' off'}" id="${id}" data-sel="${idx}">
      <div style="height:${pad}px"></div>${labels.map((t, i) => `<div class="pick-item" data-i="${i}">${h(t)}</div>`).join('')}<div style="height:${pad}px"></div>
    </div></div>${withDesc ? `
    <div class="sub pick-desc" id="${id}-d"></div>` : ''}`;
}
/* onPick(番号) は、指を止めて少したってから呼ばれる。descOf(番号) があれば説明欄に出す */
function drumInit(id, onPick, descOf) {
  const el = $('#' + id); if (!el) return;
  const desc = $('#' + id + '-d');
  const items = el.querySelectorAll('.pick-item');
  const clamp = i => Math.max(0, Math.min(items.length - 1, i));
  let cur = clamp(+el.dataset.sel), t = null;
  const mark = i => {
    items.forEach((it, k) => it.classList.toggle('on', k === i));
    if (desc && descOf) desc.innerHTML = descOf(i);
  };
  el.scrollTop = cur * PICK_H;
  mark(cur);
  if (el.classList.contains('off')) return;
  el.addEventListener('scroll', () => {
    const i = clamp(Math.round(el.scrollTop / PICK_H));
    mark(i);
    clearTimeout(t);
    t = setTimeout(() => { if (i !== cur) { cur = i; onPick(i); } }, 180);
  });
  el.addEventListener('click', ev => {
    const it = ev.target.closest('.pick-item');
    if (it) el.scrollTo({ top: +it.dataset.i * PICK_H, behavior: 'smooth' });
  });
}
/* いま真ん中にある番号(回した直後でも、保存を待たずに読める)。見るだけの欄・ないときは -1 */
function drumIndex(id) {
  const el = $('#' + id);
  if (!el || typeof el.scrollTop !== 'number' || el.classList.contains('off')) return -1;
  const n = el.querySelectorAll('.pick-item').length;
  return Math.max(0, Math.min(n - 1, Math.round(el.scrollTop / PICK_H)));
}

/* ゲーム選び(5行・説明つき) */
function pickerHtml(id, selId, enabled) {
  return drumHtml(id, GAMES.map(g => g.title), Math.max(0, GAMES.findIndex(g => g.id === selId)), enabled, 5, true);
}
/* onPick(ゲームのid) */
function pickerInit(id, onPick) {
  drumInit(id, i => onPick(GAMES[i].id), i => GAMES[i].descBase || GAMES[i].desc);
}
/* いま真ん中にあるゲームのid。見るだけの欄は null */
function pickerValue(id) {
  const i = drumIndex(id);
  return i < 0 ? null : GAMES[i].id;
}

/* ---------- 練習モード(ルームの外・1人用) ---------- */
let practiceSel = GAMES[0].id; // 選んでいるゲーム(練習モードを出入りしても覚えている)
function renderPractice() {
  clearTimers();
  setApp(`
    <h1>${T('練習モード')}</h1>
    <div class="card">
      <div class="sub">${T('遊ぶゲームを回して選ぶ(記録は保存されない)')}</div>
      ${pickerHtml('pp', practiceSel, true)}
      <button class="btn" id="go">${T('このゲームで遊ぶ')}</button>
    </div>
    <button class="btn ghost" id="back">${T('ホームに戻る')}</button>`);
  pickerInit('pp', id => { practiceSel = id; });
  $('#go').onclick = () => startPractice(practiceSel);
  $('#back').onclick = () => renderHome();
}
function startPractice(id) {
  const g = GAMES.find(x => x.id === id); if (!g) return;
  clearTimers();
  const round = { index: 0, startAt: serverNow() + COUNTDOWN_MS, delay: 2000 + Math.floor(Math.random() * 3000) };
  setApp(`
    <button class="xbtn" id="quit" aria-label="${T('やめる')}">✕</button>
    <div id="stage" class="stage"></div>`);
  stageLabel = '';
  setPlaying(true);
  let done = false;
  $('#quit').onclick = () => { done = true; clearTimers(); renderPractice(); };
  if (window.BackGuard) BackGuard.set('game', () => $('#quit') && $('#quit').onclick());
  practiceSel = id;
  const stage = $('#stage');
  g.play(stage, round, withEndShow(stage, (v, x) => { if (done) return; done = true; clearTimers(); practiceResult(g, v, x); }));
}
function practiceResult(g, v, x) {
  guardUntil = Date.now() + 700;
  setApp(`
    <h1>${h(g.title)}</h1>
    <div class="card center"><div class="sub">${T('あなたの記録')}</div><div class="big-num" style="font-size:44px">${h(g.fmt(v, x))}</div>${g.result && x !== undefined ? '<div class="viz" id="rbox"></div>' : (g.viz && x ? g.viz(v, x) : '')}</div>
    <button class="btn" id="again">${T('もう一度')}</button>
    <button class="btn sub" id="pick">${T('ゲームを選ぶ')}</button>
    <button class="btn ghost" id="home">${T('ホームに戻る')}</button>`);
  if (g.result && x !== undefined) callResult(g, $('#rbox'), x, 200);
  $('#again').onclick = guarded(() => startPractice(g.id));
  $('#pick').onclick = guarded(renderPractice);
  $('#home').onclick = guarded(() => renderHome());
}
const setMsg = t => { const m = $('#msg'); if (m) m.textContent = t; };
function getName() {
  const v = $('#name').value.trim();
  if (!v) { setMsg(T('なまえを入力してね')); return null; }
  myName = v; localStorage.setItem('name', v); return v;
}

/* 作成から12時間たった古いルームを消す(ルームを作るときに実行) */
const ROOM_TTL_MS = 12 * 60 * 60 * 1000;
async function cleanupOldRooms() {
  try {
    const snap = await db.ref('minigame-rooms').orderByChild('createdAt').endAt(serverNow() - ROOM_TTL_MS).once('value');
    snap.forEach(c => { c.ref.remove(); });
  } catch (e) { /* 失敗しても部屋作成は続ける */ }
}

async function createRoom() {
  if (busy) return;
  const name = getName(); if (!name) return;
  busy = true; setMsg(T('作成中…'));
  try {
    await cleanupOldRooms();
    for (let t = 0; t < 10; t++) {
      const id = String(Math.floor(1000 + Math.random() * 9000));
      const ref = db.ref('minigame-rooms/' + id);
      const s = await ref.once('value');
      if (s.exists()) continue;
      await ref.set({
        admin: pid, phase: 'lobby',
        createdAt: firebase.database.ServerValue.TIMESTAMP,
        players: { [pid]: { name, joinedAt: firebase.database.ServerValue.TIMESTAMP } }
      });
      busy = false; enterRoom(id); return;
    }
    setMsg(T('ルームを作れませんでした。もう一度試してね'));
  } catch (e) { setMsg(T('エラー: ') + e.message); }
  busy = false;
}

async function joinRoom() {
  if (busy) return;
  const name = getName(); if (!name) return;
  const id = $('#rid').value.trim();
  if (!/^\d{4}$/.test(id)) { setMsg(T('ルームIDは4けたの数字だよ')); return; }
  busy = true; setMsg(T('入室中…'));
  try {
    const ref = db.ref('minigame-rooms/' + id);
    const r = (await ref.once('value')).val();
    if (!r) { setMsg(T('そのルームIDは見つかりません')); busy = false; return; }
    const players = r.players || {};
    if (!players[pid]) {
      if (r.phase !== 'lobby') { setMsg(T('ゲーム中なので入れません')); busy = false; return; }
      let nm = name, k = 2;
      const names = Object.values(players).map(p => p.name);
      while (names.includes(nm)) nm = name + (k++);
      // 自分の場所(players/自分のID)にだけ書く(ルールで、人の場所には書けないため)
      if (Object.keys(players).length >= MAX_PLAYERS) { setMsg(T('満員です(最大{n}人)', { n: MAX_PLAYERS })); busy = false; return; }
      await ref.child('players/' + pid).set({ name: nm, joinedAt: Date.now() });
    }
    busy = false; enterRoom(id);
  } catch (e) { setMsg(T('エラー: ') + e.message); busy = false; }
}

/* ---------- ルーム ---------- */
function enterRoom(id) {
  roomId = id; localStorage.setItem('room', id); localStorage.setItem('room-last', id); viewKey = '';
  roomRef = db.ref('minigame-rooms/' + id);
  roomCb = roomRef.on('value', s => {
    room = s.val();
    if (!room) { leaveLocal(T('ルームが閉じられました')); return; }
    if (!room.players || !room.players[pid]) { leaveLocal(T('ルームから外れました')); return; }
    render();
    adminCheck();
  });
  adminTimer = setInterval(adminCheck, 500);
}

function leaveLocal(msg) {
  if (roomRef && roomCb) roomRef.off('value', roomCb);
  clearInterval(adminTimer); clearTimers();
  roomRef = null; roomCb = null; roomId = null; room = null; roundState = null; viewKey = '';
  localStorage.removeItem('room');
  renderHome(msg || '');
}

function leaveRoom(sure) {   // sure: 戻るボタンで、もう確認したとき
  const isAdmin = room.admin === pid;
  const others = Object.entries(room.players).filter(([id]) => id !== pid)
    .sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
  const msg = !isAdmin ? T('ルームから出る?')
    : others.length ? T('ルームから出る?({name} が新しい管理者になります)', { name: others[0][1].name })
    : T('ルームを解散する?');
  if (!sure && !confirm(msg)) return;
  const ref = db.ref('minigame-rooms/' + roomId), me = pid;
  leaveLocal('');
  if (!isAdmin) ref.child('players/' + me).remove();
  else if (others.length) ref.update({ admin: others[0][0], ['players/' + me]: null });
  else ref.remove();
}

function render() {
  const phase = room.phase;
  if (phase === 'playing') {
    const key = 'playing:' + room.round.index;
    if (viewKey !== key) { clearTimers(); viewKey = key; buildPlay(); }
    else updateWaiting();
    return;
  }
  if (phase === 'pick') {   // フルパーティのゲーム選び: 画面は1回だけ作る(ドラムロールを回している途中で戻らないように)
    if (viewKey !== 'pick') { clearTimers(); viewKey = 'pick'; guardUntil = Date.now() + 700; renderPick(); }
    else updatePick();
    return;
  }
  if (viewKey !== phase) guardUntil = Date.now() + 700;
  clearTimers(); viewKey = phase;
  if (phase === 'lobby') renderLobby();
  else if (phase === 'roundResult') renderRoundResult();
  else if (phase === 'final') renderFinal();
  else if (phase === 'announce') renderAnnounce();
}
