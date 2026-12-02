// ===== 게임 규칙 (순수 함수, 모든 기기에서 같은 결과) =====
const ROLE = {
  '도플갱어':   {team:'v', d:'다른 플레이어 1명의 카드를 보고 그 직업과 팀을 복제합니다. 예언자·강도·말썽쟁이·주정뱅이를 복제하면 바로 그 능력을 씁니다.'},
  '늑대인간':   {team:'w', d:'다른 늑대인간을 확인합니다. 혼자라면 가운데 카드 1장을 볼 수 있습니다.'},
  '하수인':     {team:'w', d:'누가 늑대인간인지 확인합니다. 늑대인간은 당신을 모릅니다. 당신이 죽어도 늑대인간이 살면 이깁니다.'},
  '프리메이슨': {team:'v', d:'다른 프리메이슨을 확인합니다.'},
  '예언자':     {team:'v', d:'다른 플레이어 1명의 카드, 또는 가운데 카드 2장을 봅니다.'},
  '강도':       {team:'v', d:'다른 플레이어와 카드를 바꾸고 새 카드를 확인합니다. 새 카드의 능력은 쓰지 않습니다.'},
  '말썽쟁이':   {team:'v', d:'다른 두 플레이어의 카드를 서로 바꿉니다. 무슨 카드인지는 모릅니다.'},
  '주정뱅이':   {team:'v', d:'가운데 카드 1장과 내 카드를 반드시 바꿉니다. 무슨 카드인지는 모릅니다.'},
  '불면증환자': {team:'v', d:'밤이 끝날 때 내 카드를 다시 확인합니다.'},
  '마을주민':   {team:'v', d:'능력이 없습니다. 말로 늑대인간을 찾아내세요.'},
  '사냥꾼':     {team:'v', d:'죽으면 내가 투표한 사람도 함께 죽습니다.'},
  '무두장이':   {team:'t', d:'혼자만의 팀입니다. 투표로 죽으면 승리합니다.'},
};
const ROLE_MAX = {'도플갱어':1,'늑대인간':2,'하수인':1,'프리메이슨':2,'예언자':1,'강도':1,'말썽쟁이':1,'주정뱅이':1,'불면증환자':1,'마을주민':3,'사냥꾼':1,'무두장이':1};
const ROLE_ORDER = Object.keys(ROLE_MAX);
const TEAM_NAME = {v:'마을 팀', w:'늑대인간 팀', t:'무두장이'};
const FILL = ['늑대인간','늑대인간','예언자','강도','말썽쟁이','불면증환자','하수인','주정뱅이','프리메이슨','사냥꾼','무두장이','도플갱어','마을주민','마을주민','마을주민'];

function recommend(n){
  const need = n + 3, r = {};
  let total = 0;
  for (const name of FILL){
    if (total >= need) break;
    if (name === '프리메이슨'){ if (need - total >= 2){ r[name] = 2; total += 2; } continue; }
    r[name] = (r[name]||0) + 1; total++;
  }
  return r;
}
function roleCount(roles){ return Object.values(roles||{}).reduce((a,b)=>a+(+b||0),0); }

function shuffle(a, rnd=Math.random){ a = a.slice(); for (let i=a.length-1;i>0;i--){ const j=Math.floor(rnd()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
function deal(seats, roles, rnd){
  const deck = [];
  for (const k of ROLE_ORDER) for (let i=0;i<(roles[k]||0);i++) deck.push(k);
  const s = shuffle(deck, rnd), initial = {};
  seats.forEach((u,i)=>initial[u]=s[i]);
  return {initial, center: s.slice(seats.length, seats.length+3)};
}

// 밤 해결. info 문장 안의 @uid@ 는 화면에서 이름으로 바뀝니다.
function resolveNight(game, choices){
  const seats = game.seats, init = game.initial;
  const cards = {}; seats.forEach(u=>cards[u]=init[u]);
  const center = game.center.slice();
  const info = {}; seats.forEach(u=>info[u]=[]);
  const isC = k => typeof k === 'number';
  const get = k => isC(k) ? center[k] : cards[k];
  const put = (k,v) => { if (isC(k)) center[k]=v; else cards[k]=v; };
  const swap = (a,b) => { const x=get(a); put(a,get(b)); put(b,x); };
  const okP = (t,u) => typeof t==='string' && t!==u && seats.includes(t);
  const okC = c => Number.isInteger(c) && c>=0 && c<3;
  let copy = null;
  const dop = seats.find(u=>init[u]==='도플갱어');
  const label = c => c==='도플갱어' ? (copy ? `도플갱어(${copy})` : '도플갱어') : c;
  const ch = u => choices[u] || {};

  const act = {
    '예언자'(u,c){
      if (c.mode==='player' && okP(c.t,u)) info[u].push(`\u0001${c.t}\u0001의 카드는 「${label(get(c.t))}」입니다.`);
      else if (c.mode==='center' && Array.isArray(c.c) && c.c.length===2 && c.c.every(okC) && c.c[0]!==c.c[1])
        info[u].push(`가운데 ${c.c[0]+1}번은 「${label(center[c.c[0]])}」, ${c.c[1]+1}번은 「${label(center[c.c[1]])}」입니다.`);
      else info[u].push('아무 카드도 보지 않았습니다.');
    },
    '강도'(u,c){
      if (okP(c.t,u)){ swap(u,c.t); info[u].push(`\u0001${c.t}\u0001와 카드를 바꿨습니다. 지금 내 카드는 「${label(cards[u])}」입니다.`); }
      else info[u].push('카드를 바꾸지 않았습니다.');
    },
    '말썽쟁이'(u,c){
      if (okP(c.a,u) && okP(c.b,u) && c.a!==c.b){ swap(c.a,c.b); info[u].push(`\u0001${c.a}\u0001와 \u0001${c.b}\u0001의 카드를 서로 바꿨습니다.`); }
      else info[u].push('카드를 바꾸지 않았습니다.');
    },
    '주정뱅이'(u,c){
      const k = okC(c.c) ? c.c : 0;
      swap(u,k); info[u].push(`가운데 ${k+1}번 카드와 내 카드를 바꿨습니다. 무엇인지는 모릅니다.`);
    },
  };

  // 1. 도플갱어
  if (dop){
    const c = ch(dop);
    const t = okP(c.dt,dop) ? c.dt : seats.find(x=>x!==dop);
    copy = init[t];
    info[dop].push(`\u0001${t}\u0001의 카드를 보고 「${copy}」을(를) 복제했습니다.`);
    if (act[copy]) act[copy](dop, c.sub || {});
  }
  // 2. 늑대인간
  const wolves = seats.filter(u=>init[u]==='늑대인간' || (u===dop && copy==='늑대인간'));
  for (const w of wolves){
    if (wolves.length===1){
      const c = okC(ch(w).wc) ? ch(w).wc : 0;
      info[w].push(`늑대인간은 나 혼자입니다. 가운데 ${c+1}번 카드는 「${label(center[c])}」입니다.`);
    } else info[w].push(`동료 늑대인간: ${wolves.filter(x=>x!==w).map(x=>`\u0001${x}\u0001`).join(', ')}`);
  }
  // 3. 하수인
  for (const m of seats.filter(u=>init[u]==='하수인' || (u===dop && copy==='하수인')))
    info[m].push(wolves.length ? `늑대인간: ${wolves.map(x=>`\u0001${x}\u0001`).join(', ')}` : '늑대인간이 없습니다. 모두 가운데에 있습니다.');
  // 4. 프리메이슨
  const masons = seats.filter(u=>init[u]==='프리메이슨' || (u===dop && copy==='프리메이슨'));
  for (const m of masons){
    const o = masons.filter(x=>x!==m);
    info[m].push(o.length ? `다른 프리메이슨: ${o.map(x=>`\u0001${x}\u0001`).join(', ')}` : '프리메이슨은 나 혼자입니다. 나머지는 가운데에 있습니다.');
  }
  // 5~8. 예언자, 강도, 말썽쟁이, 주정뱅이 (처음 받은 직업 기준)
  for (const r of ['예언자','강도','말썽쟁이','주정뱅이'])
    for (const u of seats) if (init[u]===r) act[r](u, ch(u));
  // 9. 불면증환자, 10. 불면증환자(도플갱어)
  for (const u of seats) if (init[u]==='불면증환자') info[u].push(`밤이 끝날 때 내 카드는 「${label(cards[u])}」입니다.`);
  if (dop && copy==='불면증환자') info[dop].push(`밤이 끝날 때 내 카드는 「${label(cards[dop])}」입니다.`);
  for (const u of seats) if (!info[u].length) info[u].push('밤에 할 일이 없었습니다.');

  const finalRole = u => { const c = cards[u]; return c==='도플갱어' ? (copy || '마을주민') : c; };
  return {cards, center, copy, info, finalRole, label};
}

// 투표와 승패
function resolveVote(game, night, votes){
  const seats = game.seats, fr = night.finalRole;
  const cnt = {}; seats.forEach(u=>cnt[u]=0);
  for (const u of seats){ const t = votes[u]; if (t && t!==u && cnt[t]!==undefined) cnt[t]++; }
  const max = Math.max(...Object.values(cnt));
  let dead = max<=1 ? [] : seats.filter(u=>cnt[u]===max);
  const hunterShots = [];
  for (let i=0;i<dead.length;i++){
    const d = dead[i];
    if (fr(d)==='사냥꾼' && votes[d] && seats.includes(votes[d]) && !dead.includes(votes[d])){ dead.push(votes[d]); hunterShots.push([d,votes[d]]); }
  }
  const has = (list,role) => list.filter(u=>fr(u)===role);
  const wolvesP = has(seats,'늑대인간'), minionP = has(seats,'하수인');
  const deadHas = role => dead.some(u=>fr(u)===role);
  const tannerDead = deadHas('무두장이');
  let village, wolf;
  if (wolvesP.length){ village = deadHas('늑대인간'); wolf = !deadHas('늑대인간') && !tannerDead; }
  else if (minionP.length){ village = dead.length===0 || deadHas('하수인'); wolf = dead.length>0 && !deadHas('하수인') && !tannerDead; }
  else { village = dead.length===0; wolf = false; }
  const win = {};
  for (const u of seats){
    const t = ROLE[fr(u)].team;
    win[u] = t==='v' ? village : t==='w' ? wolf : dead.includes(u);
  }
  const teams = [];
  if (village) teams.push('마을 팀');
  if (wolf) teams.push('늑대인간 팀');
  if (seats.some(u=>fr(u)==='무두장이' && dead.includes(u))) teams.push('무두장이');
  return {cnt, dead, hunterShots, win, teams, noWolves: !wolvesP.length};
}

if (typeof module !== 'undefined') module.exports = {ROLE, ROLE_MAX, ROLE_ORDER, TEAM_NAME, recommend, roleCount, deal, resolveNight, resolveVote};
