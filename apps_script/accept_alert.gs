// 수락한 후보자 텔레그램 알림 (Google Apps Script)
// '02.수락한 후보자 관리' 탭에 새 행이 올라오면 텔레그램으로 알림 (후보자 컨택용)
// 10분마다 확인하고, 이미 알린 행은 다시 알리지 않는다.
// interview_alert.gs와 같은 프로젝트에 넣어도 이름이 겹치지 않도록 ACC_/acc 접두사를 쓴다.

const ACC_SHEET_ID = '135WKLgqiTyZ0zTgd_AFW26X_tj_qw1-_dDJpqQRneco';
const ACC_TAB_NAME = '02.수락한 후보자 관리';
const ACC_TZ = 'Asia/Seoul';
const ACC_SEEN_PREFIX = 'ACC_SEEN_';
const ACC_CHUNK = 8000;     // 스크립트 속성 1개당 9KB 제한 때문에 나눠 저장
const ACC_BATCH = 10;       // 텔레그램 메시지 1개에 담는 최대 후보자 수

// 헤더명에 키워드가 들어 있으면 그 열을 쓴다. 못 찾으면 그 항목은 생략
const ACC_FIELDS = {
  name: ['후보자명', '후보명', '이름', '성명', '후보자'],
  company: ['기업명', '업체', '회사', '기업'],
  position: ['포지션명', '포지션'],
  phone: ['연락처', '휴대폰', '핸드폰', '전화'],
};

// 시간 트리거 설치: 이 함수를 한 번만 실행
function createAcceptTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'notifyAccepts')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('notifyAccepts').timeBased().everyMinutes(10).create();
}

function notifyAccepts() {
  const rows = accReadRows_();
  const props = PropertiesService.getScriptProperties();
  const stored = accLoadSeen_(props);
  const firstRun = stored === null;
  const seen = {};
  (stored || []).forEach(k => seen[k] = true);

  const fresh = [];
  const keys = [];
  rows.forEach(it => {
    keys.push(it.key);
    // 첫 실행은 기존 행을 알림 없이 기록만 한다. 같은 키가 중복되면 한 번만 알린다.
    if (!firstRun && !seen[it.key]) { fresh.push(it); seen[it.key] = true; }
  });

  for (let i = 0; i < fresh.length; i += ACC_BATCH) {
    accSendTelegram_(accBuildMessage_(fresh.slice(i, i + ACC_BATCH), fresh.length));
  }
  // 전송이 모두 성공한 뒤에만 기록한다. 실패하면 다음 실행에서 다시 시도한다.
  accSaveSeen_(props, keys);
  console.log('새 후보자 ' + fresh.length + '명 알림' + (firstRun ? ' (첫 실행: 기존 ' + keys.length + '건 기록)' : ''));
}

function accHash_(s) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8);
  return bytes.slice(0, 4).map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

function accLoadSeen_(props) {
  const first = props.getProperty(ACC_SEEN_PREFIX + '0');
  if (first === null) return null;
  let s = '';
  for (let i = 0; props.getProperty(ACC_SEEN_PREFIX + i) !== null; i++) s += props.getProperty(ACC_SEEN_PREFIX + i);
  return s ? s.split(',') : [];
}

function accSaveSeen_(props, keys) {
  Object.keys(props.getProperties()).filter(k => k.indexOf(ACC_SEEN_PREFIX) === 0).forEach(k => props.deleteProperty(k));
  const s = keys.join(',');
  const n = Math.max(1, Math.ceil(s.length / ACC_CHUNK));
  for (let i = 0; i < n; i++) props.setProperty(ACC_SEEN_PREFIX + i, s.slice(i * ACC_CHUNK, (i + 1) * ACC_CHUNK));
}

function accReadRows_() {
  const ss = SpreadsheetApp.openById(ACC_SHEET_ID);
  const sheet = ss.getSheetByName(ACC_TAB_NAME);
  if (!sheet) throw new Error("'" + ACC_TAB_NAME + "' 탭을 찾을 수 없습니다.");
  const values = sheet.getDataRange().getDisplayValues();

  // 이름 열 헤더가 있는 행을 헤더로 본다(앞 10행 안). 없으면 1행.
  let headerRow = 0;
  for (let r = 0; r < Math.min(10, values.length); r++) {
    if (values[r].some(h => ACC_FIELDS.name.some(k => String(h).indexOf(k) >= 0))) { headerRow = r; break; }
  }
  const header = values[headerRow] || [];
  const col = {};
  Object.keys(ACC_FIELDS).forEach(f => {
    const i = header.findIndex(h => ACC_FIELDS[f].some(k => String(h).indexOf(k) >= 0));
    if (i >= 0) col[f] = i;
  });

  const out = [];
  for (let r = headerRow + 1; r < values.length; r++) {
    const row = values[r];
    const o = {};
    Object.keys(col).forEach(f => o[f] = String(row[col[f]] || '').trim());
    // 식별 열을 못 찾았거나 비어 있으면 그 행의 앞쪽 값 몇 개로 대신한다
    const ident = [o.name, o.company, o.position].filter(Boolean);
    const fallback = row.map(c => String(c).trim()).filter(Boolean).slice(0, 4);
    if (!ident.length && !fallback.length) continue;  // 빈 행
    o.summary = fallback.join(' / ');
    o.key = accHash_((ident.length ? ident : fallback).join('|'));
    out.push(o);
  }
  return out;
}

function accBuildMessage_(items, total) {
  const lines = ['✅ 수락한 후보자 ' + total + '명 (컨택 필요)', ''];
  items.forEach((it, i) => {
    if (it.name || it.company || it.position) {
      lines.push('[' + (i + 1) + '] ' + (it.name || '(이름 없음)') + (it.phone ? '  ' + it.phone : ''));
      const sub = [it.company, it.position].filter(Boolean).join(' / ');
      if (sub) lines.push('    ' + sub);
    } else {
      lines.push('[' + (i + 1) + '] ' + it.summary);
    }
  });
  return lines.join('\n');
}

function accFindChatId_(token) {
  const res = JSON.parse(UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getUpdates').getContentText());
  const upd = (res.result || []).reverse().find(u => u.message && u.message.chat);
  if (!upd) throw new Error('chat id를 찾을 수 없습니다. 봇에게 먼저 메시지를 보내세요.');
  return String(upd.message.chat.id);
}

function accSendTelegram_(text) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('TELEGRAM_BOT_TOKEN');
  if (!token) throw new Error('스크립트 속성 TELEGRAM_BOT_TOKEN이 없습니다.');
  const chatId = props.getProperty('TELEGRAM_CHAT_ID') || accFindChatId_(token);
  UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'post',
    payload: { chat_id: chatId, text: text, disable_web_page_preview: 'true' },
  });
}

// 연결 테스트: 텔레그램으로 테스트 메시지 1건 전송
function testTelegram() {
  accSendTelegram_('✅ 수락 알림 봇 연결 테스트');
}
