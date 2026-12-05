// 제안 수락 텔레그램 알림 (Google Apps Script)
// 후보리스트 탭들의 '피드백' 열에서 '제안응답: 수락' 기록이 새로 생기면 텔레그램으로 알림
// 10분마다 확인하고, 이미 알린 응답(사람인 이벤트 ID)은 다시 알리지 않는다.
// interview_alert.gs와 같은 프로젝트에 넣어도 이름이 겹치지 않도록 ACC_/acc 접두사를 쓴다.

const ACC_SHEET_ID = '1TxbFMxaNSxPoMTzg21c-xSwzc5hObSrc7RC-w2Jw5_E';
const ACC_TABS = ['후보리스트', '후보리스트_2', '후보리스트_통합'];
const ACC_TZ = 'Asia/Seoul';
const ACC_RECENT_DAYS = 3;  // 이 기간보다 오래된 수락은 알리지 않는다
const ACC_SEEN_DAYS = 14;   // 알린 기록 보관 기간
const ACC_SEEN_KEY = 'ACC_SEEN';

// 헤더명으로 찾고, 못 찾으면 fallback 열(0부터: A=0, B=1, F=5, W=22)을 사용
const ACC_FIELDS = {
  company: { keys: ['A62', '기업명', '업체', '회사'], fallback: 0 },
  position: { keys: ['포지션명'], fallback: 1 },
  name: { keys: ['후보명', '후보자명', '이름'], fallback: 5 },
  feedback: { keys: ['피드백'], fallback: 22 },
};

// 시간 트리거 설치: 이 함수를 한 번만 실행
function createAcceptTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'notifyAccepts')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('notifyAccepts').timeBased().everyMinutes(10).create();
}

function notifyAccepts() {
  const props = PropertiesService.getScriptProperties();
  const stored = props.getProperty(ACC_SEEN_KEY);
  const firstRun = stored === null;
  const seen = firstRun ? {} : JSON.parse(stored);
  const now = Date.now();

  const found = accCollect_();
  const fresh = [];
  found.forEach(it => {
    if (seen[it.key]) return;
    seen[it.key] = now;
    // 첫 실행은 기존 수락 기록을 알림 없이 기록만 한다
    if (!firstRun && now - it.time <= ACC_RECENT_DAYS * 86400000) fresh.push(it);
  });

  Object.keys(seen).forEach(k => { if (now - seen[k] > ACC_SEEN_DAYS * 86400000) delete seen[k]; });

  if (fresh.length) accSendTelegram_(accBuildMessage_(fresh));  // 전송 실패 시 기록을 저장하지 않아 다음에 재시도
  props.setProperty(ACC_SEEN_KEY, JSON.stringify(seen));
  console.log('수락 ' + fresh.length + '건 알림' + (firstRun ? ' (첫 실행: 기존 ' + found.length + '건 기록)' : ''));
}

// '2026년 8월 14일 15:54' -> epoch ms (KST)
function accParseTime_(text) {
  const m = String(text).match(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*(\d{1,2}):(\d{2})/);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]);
}

function accCollect_() {
  const ss = SpreadsheetApp.openById(ACC_SHEET_ID);
  const out = [];
  const byKey = {};
  ACC_TABS.forEach(tab => {
    const sheet = ss.getSheetByName(tab);
    if (!sheet) { console.log("탭 없음: " + tab); return; }
    const rows = sheet.getDataRange().getDisplayValues();
    if (!rows.length) return;
    const header = rows[0];
    const col = {};
    Object.keys(ACC_FIELDS).forEach(f => {
      const i = header.findIndex(h => ACC_FIELDS[f].keys.some(k => String(h).trim() === k || (k.length > 2 && String(h).indexOf(k) >= 0)));
      col[f] = i >= 0 ? i : ACC_FIELDS[f].fallback;
    });
    for (let r = 1; r < rows.length; r++) {
      const fb = String(rows[r][col.feedback] || '');
      if (fb.indexOf('제안응답') < 0) continue;
      // 가장 마지막 제안응답만 현재 응답으로 본다
      const parts = fb.split('제안응답:');
      const last = parts[parts.length - 1];
      if (last.trim().indexOf('수락') !== 0) continue;
      const time = accParseTime_(last);
      if (isNaN(time)) continue;
      const ev = last.match(/이벤트:\s*([0-9a-zA-Z]+)/);
      const key = ev ? ev[1] : tab + '#' + r + '#' + time;
      if (byKey[key]) continue;  // 탭이 겹쳐도 한 번만
      const o = {
        key: key,
        time: time,
        name: String(rows[r][col.name] || '').trim(),
        company: String(rows[r][col.company] || '').trim(),
        position: String(rows[r][col.position] || '').trim(),
      };
      byKey[key] = o;
      out.push(o);
    }
  });
  return out;
}

function accBuildMessage_(items) {
  const lines = ['✅ 제안 수락 ' + items.length + '건', ''];
  items.forEach((it, i) => {
    lines.push('[' + (i + 1) + '] ' + (it.name || '(이름 없음)'));
    lines.push('    ' + it.company + ' / ' + it.position);
    lines.push('    응답 ' + Utilities.formatDate(new Date(it.time), ACC_TZ, 'M/d HH:mm'));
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
