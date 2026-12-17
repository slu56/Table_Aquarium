// 图鉴 / 我的鱼 / 统计 / 设置 面板
(() => {
  'use strict';
  const FD = window.FishData, FR = window.FishRender, api = window.pond;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let state = null, prog = null, progAt = performance.now(), agents = [];
  let tab = new URLSearchParams(location.search).get('tab') || 'dex';
  let mineFilter = 'all', mineSort = 'tier', mineLimit = 120;
  let progT0 = performance.now();

  // ───────────── 卡片里的小鱼动画（只画可见的） ─────────────
  const live = new Map();
  const visible = new Set();
  const io = new IntersectionObserver((entries) => entries.forEach((e) => (e.isIntersecting ? visible.add(e.target) : visible.delete(e.target))));

  const fishStyle = () => window.PondThemes.getTheme(state && state.settings.theme).fish;
  function attachFish(canvas, rec, opt) {
    live.set(canvas, { fish: FR.createFish(rec, 40, fishStyle()), opt: opt || {}, w: 0, h: 0 });
    io.observe(canvas);
  }
  function detachAll(root) {
    root.querySelectorAll('canvas').forEach((c) => { live.delete(c); visible.delete(c); io.unobserve(c); });
  }

  let lastT = 0;
  function loop(t) {
    requestAnimationFrame(loop);
    if (t - lastT < 30) return;
    lastT = t;
    const time = t / 1000;
    const dpr = window.devicePixelRatio || 1;
    for (const c of visible) {
      const d = live.get(c);
      if (!d) continue;
      const w = c.clientWidth, h = c.clientHeight;
      if (!w || !h) continue;
      if (w !== d.w || h !== d.h) { d.w = w; d.h = h; c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
      const g = c.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      FR.drawDisplayFish(g, d.fish, time, { x: 0, y: 0, w, h }, d.opt);
    }
  }
  requestAnimationFrame(loop);

  // ───────────── 工具 ─────────────
  const pct = (p) => { const v = p * 100; return v >= 1 ? v.toFixed(1) + '%' : v >= 0.1 ? v.toFixed(2) + '%' : v.toFixed(3) + '%'; };
  const dur = (sec) => { sec = Math.round(sec || 0); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return h ? `${h} 小时 ${m} 分` : `${m} 分 ${sec % 60} 秒`; };
  const mmss = (sec) => { sec = Math.max(0, Math.ceil(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  const date = (ts) => { const d = new Date(ts); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  const ago = (ts) => { if (!ts) return '1 小时内无活动'; const s = (Date.now() - ts) / 1000; if (s < 60) return '刚刚'; if (s < 3600) return `${Math.floor(s / 60)} 分钟前`; if (s < 86400) return `${Math.floor(s / 3600)} 小时前`; return `${Math.floor(s / 86400)} 天前`; };
  const tierOf = (id) => FD.TIER_MAP[id];

  let toastTimer = null;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  // ───────────── 标签页 ─────────────
  function switchTab(t) {
    tab = t;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
    document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === 'tab-' + t));
    render();
    document.querySelector('main').scrollTop = 0;
  }
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  function render() {
    if (!state) return;
    if (tab === 'dex') renderDex();
    else if (tab === 'mine') renderMine();
    else if (tab === 'stats') renderStats();
    else if (tab === 'style') renderStyle();
    else if (tab === 'settings') renderSettings();
  }

  // ───────────── 图鉴 ─────────────
  function renderDex() {
    const root = $('tab-dex');
    detachAll(root);
    const total = FD.SPECIES.length;
    const got = FD.SPECIES.filter((s) => state.dex[s.id] && state.dex[s.id].count > 0).length;
    let html = `<div class="summary">
      <div><div class="big">${got} / ${total}</div><div style="color:var(--dim);font-size:12px">已收录鱼种</div></div>
      <div class="progress"><i style="width:${(got / total) * 100}%"></i></div>
      ${FD.TIERS.map((t) => {
        const list = FD.SPECIES.filter((s) => s.tier === t.id);
        const n = list.filter((s) => state.dex[s.id] && state.dex[s.id].count).length;
        return `<span class="chip" style="color:${t.color}">${t.name} ${n}/${list.length}</span>`;
      }).join('')}
    </div>`;
    for (const t of FD.TIERS) {
      const list = FD.SPECIES.filter((s) => s.tier === t.id);
      html += `<h2 style="color:${t.color}">${t.name} <small>档位概率 ${pct(t.prob)} · ${list.length} 种</small></h2><div class="grid">`;
      for (const s of list) {
        const d = state.dex[s.id];
        const has = d && d.count > 0;
        html += `<div class="card ${has ? '' : 'locked'} ${t.id}" data-id="${s.id}" style="--tc:${t.color}">
          <canvas></canvas>
          <div class="name"><span><i class="tierdot"></i>${has ? esc(s.name) : '？？？'}</span>${has && d.shinyCount ? '<span title="钓到过闪光个体">✨</span>' : ''}</div>
          <div class="meta"><span>${pct(s.prob)}</span><span>${has ? '×' + d.count : '未钓到'}</span></div>
        </div>`;
      }
      html += '</div>';
    }
    root.innerHTML = html;
    root.querySelectorAll('.card').forEach((card) => {
      const s = FD.SPECIES_MAP[card.dataset.id];
      const has = state.dex[s.id] && state.dex[s.id].count > 0;
      attachFish(card.querySelector('canvas'), { speciesId: s.id, seed: 1000 + FD.SPECIES.indexOf(s) * 7919, shiny: false }, has ? {} : { silhouette: '#c5d6d9', noFx: true });
      card.addEventListener('click', () => has ? openDetail(s.id) : toast(`还没钓到过这种【${tierOf(s.tier).name}】鱼，让 AI 继续干活吧`));
    });
  }

  function openDetail(id, shinyPreview) {
    const s = FD.SPECIES_MAP[id], t = tierOf(s.tier);
    const d = state.dex[id] || { count: 0 };
    const own = state.fish.filter((f) => f.speciesId === id);
    const card = $('modalCard');
    detachAll(card);
    card.style.setProperty('--tc', t.color);
    card.innerHTML = `
      <canvas></canvas>
      <h3><span style="color:${t.color}">【${t.name}】</span>${shinyPreview ? '✨' : ''}${esc(s.name)}</h3>
      <p class="desc">${esc(s.desc)}</p>
      <div class="kv">
        <div><b>${pct(s.prob)}</b><span>钓一竿钓到它的概率</span></div>
        <div><b>${s.size[0]} ~ ${s.size[1]} cm</b><span>体长范围</span></div>
        <div><b>${d.count || 0} 条</b><span>累计钓到</span></div>
        <div><b>${d.maxSize ? d.maxSize + ' cm' : '-'}</b><span>最大纪录</span></div>
        <div><b>${own.length} 条</b><span>当前拥有（鱼塘 ${own.filter((f) => f.inPond).length}）</span></div>
        <div><b>${d.shinyCount || 0} 条</b><span>闪光个体</span></div>
      </div>
      <div class="foot">
        ${d.firstAt ? `<span style="color:var(--dim);font-size:12px;margin-right:auto;align-self:center">首次钓到：${date(d.firstAt)}</span>` : ''}
        ${d.shinyCount ? `<button class="btn" id="mShiny">${shinyPreview ? '看普通色' : '看闪光色 ✨'}</button>` : ''}
        <button class="btn primary" id="mClose">关闭</button>
      </div>`;
    attachFish(card.querySelector('canvas'), { speciesId: id, seed: 4242 + FD.SPECIES.indexOf(s), shiny: !!shinyPreview });
    $('modal').classList.remove('hidden');
    $('mClose').onclick = closeModal;
    if ($('mShiny')) $('mShiny').onclick = () => openDetail(id, !shinyPreview);
  }
  function closeModal() { detachAll($('modalCard')); $('modal').classList.add('hidden'); }
  $('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  // ───────────── 我的鱼 ─────────────
  function renderMine() {
    const root = $('tab-mine');
    detachAll(root);
    const all = state.fish;
    const inPond = all.filter((f) => f.inPond).length;
    const pending = all.filter((f) => f.pending).length;
    if (mineFilter === 'pending' && !pending) mineFilter = 'all';
    let list = mineFilter === 'pond' ? all.filter((f) => f.inPond)
      : mineFilter === 'basket' ? all.filter((f) => !f.inPond && !f.pending)
      : mineFilter === 'pending' ? all.filter((f) => f.pending) : all.slice();
    const rank = (f) => FD.tierRank((FD.SPECIES_MAP[f.speciesId] || {}).tier);
    if (mineSort === 'tier') list.sort((a, b) => rank(b) - rank(a) || (b.shiny - a.shiny) || b.caughtAt - a.caughtAt);
    else if (mineSort === 'new') list.sort((a, b) => b.caughtAt - a.caughtAt);
    else list.sort((a, b) => b.size - a.size);

    let html = `<div class="toolbar">
      <div class="seg" id="mFilter">
        <button data-v="all">全部 ${all.length}</button><button data-v="pond">鱼塘中 ${inPond}</button>${pending ? `<button data-v="pending">📥 待选 ${pending}</button>` : ''}<button data-v="basket">鱼篓里 ${all.length - inPond - pending}</button>
      </div>
      <div class="seg" id="mSort"><button data-v="tier">按稀有度</button><button data-v="new">按时间</button><button data-v="size">按体长</button></div>
      <span class="spacer"></span>
      <span style="color:#c98a12;font-weight:bold;margin-right:4px">🪙 ${state.coins || 0}</span>
      <button class="btn small coin" id="mSellC" title="鱼篓和待选里的普通鱼（不含闪光、不动鱼塘）全部卖掉" style="flex:none">卖掉普通</button>
      <button class="btn small coin" id="mSellU" title="鱼篓和待选里的优良及以下（不含闪光、不动鱼塘）全部卖掉" style="flex:none;margin-right:10px">卖掉优良及以下</button>
      <span style="color:var(--dim)">鱼塘容量 ${inPond} / ${state.settings.pondCapacity}</span>
    </div>
    ${pending ? `<div class="hint" style="margin:-4px 0 12px">📥 鱼塘满了，这 ${pending} 条和塘里最普通的鱼同级，等你决定：「换进鱼塘」会把塘里最普通、最小的那条换成金币；也可以直接把新鱼换成金币。想自己挑换哪条，点桌面鱼塘左下角的 📥。</div>` : ''}`;
    if (!list.length) {
      html += `<div class="empty">${all.length ? '这里还没有鱼' : '还没有鱼。<br>打开 Claude Code 或 Codex 干点活，AI 每干活 5 分钟得 1 枚金币，3 枚金币钓一竿（点桌面鱼塘上的 🪙）。'}</div>`;
    } else {
      html += '<div class="grid small">';
      for (const f of list.slice(0, mineLimit)) {
        const s = FD.SPECIES_MAP[f.speciesId];
        if (!s) continue;
        const t = tierOf(s.tier);
        const grade = FD.sizeGrade(s, f.size);
        html += `<div class="card ${f.shiny ? 'shiny' : ''} ${t.id}" style="--tc:${t.color}" data-uid="${f.uid}">
          <canvas></canvas>
          <div class="name"><span style="color:${t.color}"><i class="tierdot"></i>${esc(s.name)}</span><span style="font-weight:normal;font-size:12px">${f.size}cm${grade ? ' · ' + grade : ''}</span></div>
          <div class="meta"><span>${date(f.caughtAt)}</span><span>${f.inPond ? '🌊 鱼塘' : f.pending ? '📥 待选' : '🧺 鱼篓'}</span></div>
          <div class="actions">
            <button class="btn small" data-act="toggle">${f.inPond ? '收回鱼篓' : f.pending ? '换进鱼塘' : '放入鱼塘'}</button>
            <button class="btn small coin" data-act="release">换成 ${FD.coinValue(s, f.size, f.shiny)} 🪙</button>
          </div>
        </div>`;
      }
      html += '</div>';
      if (list.length > mineLimit) html += `<div style="text-align:center;margin-top:14px"><button class="btn" id="mMore">再显示 ${Math.min(120, list.length - mineLimit)} 条（共 ${list.length}）</button></div>`;
    }
    root.innerHTML = html;
    root.querySelectorAll('#mFilter button').forEach((b) => { b.classList.toggle('active', b.dataset.v === mineFilter); b.onclick = () => { mineFilter = b.dataset.v; mineLimit = 120; renderMine(); }; });
    // 一键卖：只卖鱼篓和待选里的，鱼塘里的和闪光的不动；点两次确认
    for (const [id, tier, label] of [['mSellC', 'common', '普通'], ['mSellU', 'uncommon', '优良及以下']]) {
      const btn = $(id);
      const g = FD.tierRank(tier);
      const n = all.filter((f) => !f.inPond && !f.shiny && FD.tierRank(FD.SPECIES_MAP[f.speciesId].tier) <= g).length;
      btn.disabled = !n;
      btn.textContent = `卖掉${label}${n ? ` ×${n}` : ''}`;
      btn.onclick = async () => {
        if (!btn.classList.contains('confirm')) { btn.classList.add('confirm'); btn.textContent = `确认卖掉 ${n} 条？`; setTimeout(() => renderMine(), 3000); return; }
        const r = await api.sellBelow(tier);
        if (r && r.ok) toast(`卖掉了 ${r.count} 条，+${r.coins} 🪙（现在有 ${r.total} 🪙）`);
      };
    }
    root.querySelectorAll('#mSort button').forEach((b) => { b.classList.toggle('active', b.dataset.v === mineSort); b.onclick = () => { mineSort = b.dataset.v; renderMine(); }; });
    if ($('mMore')) $('mMore').onclick = () => { mineLimit += 120; renderMine(); };
    root.querySelectorAll('.card').forEach((card) => {
      const f = state.fish.find((x) => x.uid === card.dataset.uid);
      attachFish(card.querySelector('canvas'), f);
      card.querySelector('canvas').onclick = () => openDetail(f.speciesId, f.shiny);
      card.querySelector('[data-act="toggle"]').onclick = async (e) => {
        e.stopPropagation();
        if (f.pending) {
          // 待选换进鱼塘：塘满时换掉塘里最普通、最小的那条（它会换成金币）
          const g = (x) => FD.tierRank(FD.SPECIES_MAP[x.speciesId].tier) * 10 + (x.shiny ? 5 : 0);
          const target = state.fish.filter((x) => x.inPond).sort((a, b) => g(a) - g(b) || a.size - b.size)[0];
          const r = await api.swapIn(f.uid, target && target.uid);
          if (!r.ok) toast(r.msg);
          else toast(r.coins ? `换进来啦，换下的${FD.SPECIES_MAP[target.speciesId].name}换成了 ${r.coins} 🪙` : '放进鱼塘啦');
          return;
        }
        const r = await api.setInPond(f.uid, !f.inPond);
        if (!r.ok) toast(r.msg);
      };
      const rel = card.querySelector('[data-act="release"]');
      const label = rel.textContent;
      rel.onclick = async (e) => {
        e.stopPropagation();
        if (!rel.classList.contains('confirm')) {
          rel.classList.add('confirm'); rel.textContent = '确认换成金币？';
          setTimeout(() => { rel.classList.remove('confirm'); rel.textContent = label; }, 3000);
          return;
        }
        const r = await api.sell(f.uid);
        if (r && r.ok) toast(`${FD.SPECIES_MAP[f.speciesId].name} 换成了 ${r.coins} 🪙（现在有 ${r.total} 🪙）`);
      };
    });
  }

  // ───────────── 风格 ─────────────
  function renderStyle() {
    const root = $('tab-style');
    const cur = window.PondThemes.resolveId(state.settings.theme);
    root.innerHTML = `<h2>鱼塘风格 <small>点一下立刻切换，桌面上的鱼塘会马上变样</small></h2>
      <div class="style-grid">${window.PondThemes.THEMES.map((t, i) => `
        <div class="style-card ${t.id === cur ? 'on' : ''}" data-id="${t.id}">
          <div class="shot"><img src="../../assets/theme-previews/${t.id}.png" alt="${esc(t.name)}" onerror="this.style.display='none'"></div>
          <div class="meta2"><b>${i + 1}. ${esc(t.name)}</b>${t.tags.map((g) => `<span class="tag">${esc(g)}</span>`).join('')}
            <button class="btn ${t.id === cur ? '' : 'primary'} use">${t.id === cur ? '使用中' : '使用'}</button></div>
          <p>${esc(t.desc)}</p>
        </div>`).join('')}</div>`;
    root.querySelectorAll('.style-card').forEach((c) => c.onclick = () => {
      if (c.dataset.id === cur) return;
      api.setSettings({ theme: c.dataset.id });
      toast(`已切换为「${window.PondThemes.getTheme(c.dataset.id).name}」`);
    });
  }

  // ───────────── 统计 ─────────────
  function renderStats() {
    const root = $('tab-stats');
    const st = state.stats;
    const shinies = state.fish.filter((f) => f.shiny).length;
    const mon = (prog && prog.monitor) || { sources: {} };
    const days = Math.max(1, (Date.now() - (state.createdAt || Date.now())) / 86400000);
    let html = `<h2>摸鱼成就</h2><div class="stats">
      <div class="stat"><div class="k">AI 累计工作</div><div class="v">${dur(st.activeSeconds)}</div><div class="s">这些时间里你都在摸鱼 😎</div></div>
      <div class="stat"><div class="k">Claude Code</div><div class="v">${dur(st.bySource.claude)}</div></div>
      <div class="stat"><div class="k">Codex</div><div class="v">${dur(st.bySource.codex)}</div></div>
      <div class="stat"><div class="k">金币</div><div class="v" style="color:#c98a12">🪙 ${state.coins || 0}</div><div class="s">干活攒 ${st.coinsFromWork || 0} · 卖鱼 ${st.coinsEarned || 0} · 钓鱼花 ${st.coinsSpent || 0}</div></div>
      <div class="stat"><div class="k">下一枚金币</div><div class="v" id="stNext">-</div><div class="s" id="stNextS"></div></div>
      <div class="stat"><div class="k">累计钓到</div><div class="v">${st.totalCatches} 条</div><div class="s">钓了 ${st.draws || 0} 竿 · 平均每天 ${(st.totalCatches / days).toFixed(1)} 条</div></div>
      <div class="stat"><div class="k">当前拥有</div><div class="v">${state.fish.length} 条</div><div class="s">卖掉 ${st.sold || 0} 条${st.released ? `，旧版放生 ${st.released} 条` : ''}</div></div>
      <div class="stat"><div class="k">闪光个体</div><div class="v">${shinies} 条</div><div class="s">概率 1/${Math.round(1 / FD.SHINY_RATE)}</div></div>
      <div class="stat"><div class="k">史诗保底</div><div class="v">${st.sinceEpic} / ${FD.PITY_EPIC}</div><div class="s">连续 ${FD.PITY_EPIC} 竿必出史诗以上</div></div>
    </div>
    <h2>AI 检测状态 <small>读取会话记录文件的修改时间，不读取内容</small></h2>
    <table><tr><th>来源</th><th>状态</th><th>活跃会话</th><th>最近活动</th></tr>
    ${Object.entries(mon.sources || {}).map(([id, s]) => `<tr>
      <td>${esc(s.name)}</td>
      <td>${!s.enabled ? '<span style="color:var(--dim)">已关闭</span>' : !s.found ? '<span style="color:var(--warn)">未找到目录</span>' : s.active ? '<span style="color:#43e08a">● 工作中</span>' : '<span style="color:var(--dim)">○ 空闲</span>'}</td>
      <td>${s.active}</td><td>${ago(s.last)}</td></tr>`).join('')}
    </table>
    <h2>稀有度分布 <small>实际 vs 理论</small></h2>
    <table><tr><th style="width:90px">稀有度</th><th style="width:70px">数量</th><th style="width:80px">实际</th><th style="width:80px">理论</th><th></th></tr>
    ${FD.TIERS.map((t) => { const n = st.byTier[t.id] || 0, r = st.totalCatches ? n / st.totalCatches : 0; return `<tr style="--tc:${t.color}"><td style="color:${t.color}">${t.name}</td><td>${n}</td><td>${pct(r)}</td><td>${pct(t.prob)}</td><td><div class="bar" style="width:${Math.min(100, r * 100 / 0.55 * 0.9)}%"></div></td></tr>`; }).join('')}
    </table>
    <h2>最近钓到的鱼 <small>最多显示 40 条</small></h2>`;
    if (!state.log.length) html += '<div class="empty">还没有记录</div>';
    else {
      html += '<table><tr><th>时间</th><th>鱼</th><th>体长</th><th>备注</th></tr>';
      for (const l of state.log.slice(0, 40)) {
        const s = FD.SPECIES_MAP[l.speciesId]; if (!s) continue;
        const t = tierOf(s.tier);
        html += `<tr><td>${date(l.at)}</td><td><span style="color:${t.color}">【${t.name}】</span>${l.shiny ? '✨' : ''}${esc(s.name)}</td><td>${l.size} cm</td><td style="color:var(--dim)">${[l.pity ? '保底' : '', l.sold ? `卖了 ${l.sold}🪙` : '', l.pending ? '待选' : '', l.reason === 'debug' ? '调试' : l.reason === 'demo' ? '演示' : l.reason === 'ai' ? '旧版自动钓' : l.reason === 'premium' ? '旧版高级饵' : ''].filter(Boolean).join(' ')}</td></tr>`;
      }
      html += '</table>';
    }
    root.innerHTML = html;
    tickStats();
  }

  function remainSec() {
    if (!prog) return 0;
    const active = prog.monitor && prog.monitor.active;
    const local = Math.min(prog.interval, prog.progress + (active ? (performance.now() - progAt) / 1000 * prog.multiplier : 0));
    return (prog.interval - local) / Math.max(1, prog.multiplier || 1);
  }

  function tickStats() {
    if (!prog) return;
    const active = prog.monitor && prog.monitor.active;
    if ($('stNext')) {
      $('stNext').textContent = mmss(remainSec());
      $('stNextS').textContent = active ? `AI 工作中${prog.multiplier > 1 ? `，多开加速 ×${prog.multiplier}` : ''}` : 'AI 空闲，进度暂停';
    }
    const names = Object.entries(prog.monitor.sources || {}).filter(([, s]) => s.enabled && s.active).map(([id]) => id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : '自定义');
    const need = agents.find((a) => a.state === 'needs_you');
    $('hdrStatus').innerHTML = (need ? `<span class="badge no">🙋 ${esc(need.project)} 需要你</span>` : '') +
      `<span class="dot ${active ? 'on' : ''}"></span>${active ? names.join(' + ') + ' 干活中' : 'AI 休息中'} · <b style="color:#c98a12">🪙 ${(state && state.coins) || 0}</b> · 下一枚金币 ${mmss(remainSec())}`;
  }
  setInterval(tickStats, 1000);

  // ───────────── 设置 ─────────────
  function renderSettings() {
    const root = $('tab-settings');
    const st = state.settings;
    const opt = (v, cur, label) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${label}</option>`;
    root.innerHTML = `
    <h2>金币钓鱼</h2>
    <div class="form">
      <label class="k">赚金币</label>
      <div><b>AI 每干活 5 分钟 → 1 🪙</b>（固定）
        <div class="hint">多个 AI 会话同时干活按总工作量算：每多一个会话 +50%，最高 ×3。卖鱼也能换金币。</div></div>
      <label class="k">钓鱼</label>
      <div>钓一竿 ${FD.DRAW_COST} 🪙 · 十连竿 ${FD.TEN_COST} 🪙（必出稀有及以上）<br>连续 ${FD.PITY_EPIC} 竿没出史诗及以上，第 ${FD.PITY_EPIC} 竿必出
        <div class="hint">点桌面鱼塘状态条上的 🪙 打开金币钓鱼；快捷键 F 钓一竿、T 十连竿；右键菜单和托盘菜单里也能钓。</div></div>
      <label class="k">钓到自动卖</label>
      <div><select id="sAutoSell">${opt('none', st.autoSell, '不自动卖')}${opt('common', st.autoSell, '普通鱼直接卖掉')}${opt('uncommon', st.autoSell, '优良及以下直接卖掉')}</select>
        <div class="hint">闪光的鱼不会被自动卖掉。</div></div>
      <label class="k">"正在工作"的判定窗口</label>
      <div><select id="sWindow">${[30, 60, 120, 300].map((s) => opt(s, st.activeWindowSec, s + ' 秒')).join('')}</select>
        <div class="hint">会话记录文件在这段时间内有写入，就认为 AI 正在工作。AI 跑长命令时可以调大。</div></div>
    </div>
    <h2>鱼塘</h2>
    <div class="form">
      <label class="k">鱼塘大小</label>
      <div><select id="sSize">${opt('mini', st.pondSize, '迷你 300×215')}${opt('small', st.pondSize, '小 360×260')}${opt('medium', st.pondSize, '中 480×340')}${opt('large', st.pondSize, '大 640×450')}</select></div>
      <label class="k">鱼塘容量</label>
      <div><input type="range" id="sCap" min="3" max="30" step="1" value="${st.pondCapacity}" /> <span id="sCapV">${st.pondCapacity}</span> 条
        <div class="hint">满了以后和塘里最普通的鱼比：新鱼更高级 → 那条自动卖掉；新鱼更普通 → 新鱼直接卖掉；一样级别 → 放进"待选"，由你决定换掉哪条或把新鱼卖掉。</div></div>
      <label class="k">不透明度</label>
      <div><input type="range" id="sOpacity" min="30" max="100" step="5" value="${Math.round(st.opacity * 100)}" /> <span id="sOpacityV">${Math.round(st.opacity * 100)}%</span></div>
      <label class="k">动画帧率</label>
      <div><select id="sFps">${opt(15, st.fps, '15 帧 · 省电')}${opt(20, st.fps, '20 帧 · 标准')}${opt(30, st.fps, '30 帧 · 流畅')}</select>
        <div class="hint">透明悬浮窗每一帧都有固定开销，帧率越低越省电。</div></div>
      <label class="k">窗口</label>
      <div style="display:flex;gap:18px">
        <label class="switch"><input type="checkbox" id="sTop" ${st.alwaysOnTop ? 'checked' : ''}/>总在最前</label>
        <label class="switch"><input type="checkbox" id="sAuto" ${st.autoLaunch ? 'checked' : ''}/>开机自启</label>
        <label class="switch" title="透明悬浮窗下，软件渲染通常更省电；重启后生效"><input type="checkbox" id="sGpu" ${st.gpu ? 'checked' : ''}/>硬件加速（重启生效）</label>
      </div>
      <label class="k">系统通知</label>
      <div><select id="sNotify">${opt('none', st.notifyMinTier, '关闭')}${['rare', 'epic', 'legendary', 'mythic'].map((t) => opt(t, st.notifyMinTier, tierOf(t).name + ' 及以上')).join('')}</select></div>
    </div>
    <h2>AI 检测来源</h2>
    <div class="form">
      <label class="k">内置来源</label>
      <div style="display:flex;gap:18px">
        <label class="switch"><input type="checkbox" id="sClaude" ${st.sources.claude !== false ? 'checked' : ''}/>Claude Code</label>
        <label class="switch"><input type="checkbox" id="sCodex" ${st.sources.codex !== false ? 'checked' : ''}/>Codex</label>
      </div>
      <label class="k">自定义目录<div class="hint">每行一个；目录里有文件被写入就算 AI 在工作，可用于其他 AI 工具的日志/会话目录</div></label>
      <div><textarea id="sDirs" placeholder="例如：C:\\Users\\me\\.gemini\\tmp">${esc((st.customDirs || []).join('\n'))}</textarea>
        <div style="margin-top:6px"><button class="btn primary" id="sDirsSave">保存目录</button></div></div>
    </div>
    <h2>Claude 状态提醒 <small>在鱼塘里用浮漂显示"需要你 / 做完啦 / 干活中"</small></h2>
    <div class="form">
      <label class="k">Claude Code 钩子</label>
      <div>
        ${state.hooks.installed ? '<span class="badge ok">已安装</span>' : state.hooks.partial ? '<span class="badge no">部分安装</span>' : '<span class="badge no">未安装</span>'}
        <button class="btn ${state.hooks.installed ? '' : 'primary'}" id="sHookInstall" style="margin-left:8px">${state.hooks.installed ? '重新安装' : '一键安装'}</button>
        ${state.hooks.installed || state.hooks.partial ? '<button class="btn danger" id="sHookRemove">卸载</button>' : ''}
        <div class="hint">会在 <span class="mono">${esc(state.hooks.settingsFile)}</span> 里追加异步钩子（不会拖慢 Claude，也不会动你已有的其他钩子，修改前自动备份为 settings.json.fishpond-backup）。<br>钩子只记录事件类型、项目目录和工具名，不记录对话内容。新开的 Claude 会话生效。</div>
        ${state.hooks.error ? `<div class="hint" style="color:var(--warn)">${esc(state.hooks.error)}</div>` : ''}
      </div>
      <label class="k">显示</label>
      <div style="display:flex;gap:18px;flex-wrap:wrap">
        <label class="switch"><input type="checkbox" id="sShowAgents" ${st.showAgents !== false ? 'checked' : ''}/>在鱼塘里显示会话浮漂</label>
        <label class="switch"><input type="checkbox" id="sShowOnNeed" ${st.showOnNeed !== false ? 'checked' : ''}/>需要我时自动弹出鱼塘</label>
      </div>
      <label class="k">当前会话</label>
      <div>${agents.length ? `<div class="agents">${agents.map((a) => `<span class="agent">${{ needs_you: '🙋 需要你', done: '✅ 做完啦', waiting: '💬 等你回复', error: '⚠️ 出错了', working: '⏳ 干活中' }[a.state] || a.state} · ${esc(a.project)}</span>`).join('')}</div>` : `<span style="color:var(--dim)">${state.hooks.installed ? '暂时没有活跃的 Claude 会话' : '安装钩子后，这里会显示各个 Claude 会话的状态'}</span>`}</div>
    </div>
    <h2>概率与价格</h2>
    <table><tr><th>稀有度</th><th>钓一竿的概率</th><th>卖价</th><th>鱼种数</th><th>说明</th></tr>
      ${FD.TIERS.map((t) => `<tr><td style="color:${t.color}">${t.name}</td><td>${pct(t.prob)}</td><td>${t.sell}~${Math.round(t.sell * 1.5)} 🪙</td><td>${FD.SPECIES.filter((s) => s.tier === t.id).length}</td><td style="color:var(--dim)">档位内按权重分配，每种鱼的概率见图鉴</td></tr>`).join('')}
      <tr><td>✨ 闪光</td><td>1/${Math.round(1 / FD.SHINY_RATE)}</td><td>×${FD.SHINY_SELL}</td><td>-</td><td style="color:var(--dim)">任何鱼都可能是异色闪光个体</td></tr>
      <tr><td>保底</td><td>-</td><td>-</td><td>-</td><td style="color:var(--dim)">十连竿必出稀有及以上；连续 ${FD.PITY_EPIC} 竿没出史诗及以上，第 ${FD.PITY_EPIC} 竿必出</td></tr>
    </table>
    <div class="hint" style="margin-top:6px">卖价：个头越大越值钱，最多 +50%。</div>
    <h2>版本与更新</h2>
    <div class="form">${updateRows()}</div>
    <h2>其他</h2>
    <div class="form">
      <label class="k">存档位置</label><div class="mono">${esc(state.userData)}</div>
      ${state.dev ? `<label class="k">调试（--dev 模式）</label><div style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn" data-dev="">免费钓一条</button>
        ${FD.TIERS.map((t) => `<button class="btn" data-dev="${t.id}" style="color:${t.color}">${t.name}</button>`).join('')}</div>` : ''}
      <label class="k">退出</label><div><button class="btn danger" id="sQuit">退出桌面鱼塘</button></div>
    </div>`;

    const set = (patch) => api.setSettings(patch);
    $('sAutoSell').onchange = (e) => set({ autoSell: e.target.value });
    $('sWindow').onchange = (e) => set({ activeWindowSec: Number(e.target.value) });
    $('sSize').onchange = (e) => set({ pondSize: e.target.value });
    $('sCap').oninput = (e) => { $('sCapV').textContent = e.target.value; };
    $('sCap').onchange = (e) => set({ pondCapacity: Number(e.target.value) });
    $('sOpacity').oninput = (e) => { $('sOpacityV').textContent = e.target.value + '%'; set({ opacity: Number(e.target.value) / 100 }); };
    $('sTop').onchange = (e) => set({ alwaysOnTop: e.target.checked });
    $('sFps').onchange = (e) => set({ fps: Number(e.target.value) });
    $('sGpu').onchange = (e) => { set({ gpu: e.target.checked }); toast('重启桌面鱼塘后生效'); };
    $('sAuto').onchange = (e) => set({ autoLaunch: e.target.checked });
    $('sNotify').onchange = (e) => set({ notifyMinTier: e.target.value });
    $('sClaude').onchange = (e) => set({ sources: { claude: e.target.checked } });
    $('sCodex').onchange = (e) => set({ sources: { codex: e.target.checked } });
    $('sDirsSave').onclick = () => { set({ customDirs: $('sDirs').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) }); toast('已保存，开始监控'); };
    $('sQuit').onclick = () => api.quit();
    $('sShowAgents').onchange = (e) => set({ showAgents: e.target.checked });
    $('sShowOnNeed').onchange = (e) => set({ showOnNeed: e.target.checked });
    $('sHookInstall').onclick = async () => {
      const r = await api.installHooks();
      toast(r.ok ? '钩子已安装 🎉 新开的 Claude 会话就会显示状态' : '安装失败：' + r.msg);
    };
    if ($('sHookRemove')) $('sHookRemove').onclick = async () => {
      const r = await api.uninstallHooks();
      toast(r.ok ? '钩子已卸载' : '卸载失败：' + r.msg);
    };
    root.querySelectorAll('[data-dev]').forEach((b) => b.onclick = () => api.devCatch(b.dataset.dev || null));
    if ($('sAutoUpdate')) $('sAutoUpdate').onchange = (e) => set({ autoUpdate: e.target.checked });
    if ($('sUpdCheck')) $('sUpdCheck').onclick = async () => {
      $('sUpdCheck').disabled = true;
      const u = await api.checkUpdate();
      if (u && u.status === 'latest') toast('已经是最新版本了');
    };
    if ($('sUpdInstall')) $('sUpdInstall').onclick = () => { $('sUpdInstall').disabled = true; api.installUpdate(); };
  }

  /** 更新状态那一行的文字 */
  function updateText(u) {
    const at = u.checkedAt ? new Date(u.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
    return {
      checking: '正在检查更新…',
      latest: `✅ 已经是最新版本${at ? `（${at} 检查过）` : ''}`,
      downloading: `⬇️ 正在下载新版本 v${u.version}… ${u.percent || 0}%`,
      ready: `🎁 新版本 v${u.version} 已经下载好了`,
      installing: '正在更新，鱼塘马上会重新打开…',
      error: `⚠️ ${u.error || '检查更新失败'}`,
    }[u.status] || '';
  }

  function updateRows() {
    const u = state.update;
    const ver = `<b>v${esc(state.version || '')}</b>`;
    if (!u || !u.supported) {
      return `<label class="k">当前版本</label><div>${ver} <span style="color:var(--dim)">· 从源码运行的开发版不自动更新，用 git pull 拿新代码</span></div>`;
    }
    const busy = ['checking', 'downloading', 'installing'].includes(u.status);
    const btn = u.status !== 'ready' ? `<button class="btn" id="sUpdCheck" ${busy ? 'disabled' : ''}>检查更新</button>`
      : u.canInstall || u.manual ? `<button class="btn primary" id="sUpdInstall">${u.canInstall ? '立即更新' : '打开安装包'}</button>` : '';
    const readyHint = u.status !== 'ready' ? ''
      : u.canInstall ? '鱼塘会关掉，装好新版本后自动重新打开，鱼和金币都不会丢。'
        : u.manual ? '打开安装包后，把「桌面鱼塘」拖进「应用程序」替换旧版本。'
          : '从源码运行的开发版不能自动安装，用 git pull 拿新代码。';
    return `
      <label class="k">当前版本</label>
      <div>${ver} <span id="sUpdStatus" style="margin:0 8px">${esc(updateText(u))}</span>${btn}
        ${readyHint ? `<div class="hint">${readyHint}</div>` : ''}</div>
      <label class="k">自动更新</label>
      <div><label class="switch"><input type="checkbox" id="sAutoUpdate" ${state.settings.autoUpdate !== false ? 'checked' : ''}/>有新版本时自动下载、自动安装</label>
        <div class="hint">每隔几个小时看一次 GitHub 上有没有新版本，有的话在后台下载好（约 130 MB），然后在鱼塘里提示你：点一下就马上更新；不点的话，下次打开鱼塘时自动装上。关掉以后，可以在这里手动检查更新。</div></div>`;
  }

  // ───────────── 事件 ─────────────
  api.onState((s) => {
    state = s;
    const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#tab-settings');
    if (tab === 'settings' && focused && /TEXTAREA|INPUT/.test(document.activeElement.tagName) && document.activeElement.type !== 'checkbox') return;
    render();
  });
  api.onProgress((p) => {
    prog = p; progAt = performance.now();
    if (tab === 'stats' && state && document.querySelector('#tab-stats table')) {
      // 只在来源状态变化时重绘统计页，避免频繁闪烁
      const sig = JSON.stringify(Object.values(p.monitor.sources || {}).map((s) => [s.active, Math.floor(s.last / 60000)]));
      if (sig !== renderStats.sig) { renderStats.sig = sig; renderStats(); }
    }
    tickStats();
  });
  api.onDraw((ev) => {
    if (!state || !ev.results.length) return;
    const best = ev.results.slice().sort((a, b) => FD.tierRank(b.tier) - FD.tierRank(a.tier))[0];
    const s = FD.SPECIES_MAP[best.fish.speciesId];
    toast(`🎣 ${ev.count > 1 ? `钓了 ${ev.count} 竿，最好的是` : '钓到'}【${tierOf(best.tier).name}】${best.fish.shiny ? '✨' : ''}${s.name} ${best.fish.size}cm${best.isNew ? '（图鉴新收录！）' : ''}`);
  });
  api.onTab((t) => switchTab(t));
  api.onAgents((list) => {
    agents = list;
    tickStats();
    const focused = document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName);
    if (tab === 'settings' && !focused) renderSettings();
  });
  api.onUpdate((u) => {
    if (!state) return;
    const prev = state.update;
    state.update = u;
    if (tab !== 'settings') return;
    // 只是下载进度变了：改一下那行字就好，不整页重画
    if (prev && prev.status === u.status && $('sUpdStatus')) { $('sUpdStatus').textContent = updateText(u); return; }
    const focused = document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName) && document.activeElement.type !== 'checkbox';
    if (!focused) renderSettings();
  });
  api.onDebug('detail', (id) => openDetail(id));

  api.getState().then((s) => {
    state = s; prog = s.progress; progAt = performance.now(); agents = s.agents || [];
    switchTab(tab);
    tickStats();
  });
})();
