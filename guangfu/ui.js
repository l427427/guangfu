// ui.js — 大屏仪表盘 / 日志 / 报告 / 信息卡
const $ = (id) => document.getElementById(id);

let logCount = 0;

export function log(msg, type = 'info') {
  const box = $('logBox');
  if (!box) return;
  const t = new Date();
  const ts = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
  const line = document.createElement('div');
  line.className = `log-line ${type}`;
  line.innerHTML = `<span class="ts">[${ts}]</span><span class="msg">${msg}</span>`;
  box.appendChild(line);
  logCount++;
  if (logCount > 200) {
    box.removeChild(box.firstChild);
  }
  box.scrollTop = box.scrollHeight;
}

export function alertBanner(text, level = 'danger', duration = 2800) {
  const b = $('alertBanner');
  if (!b) return;
  b.className = `alert-banner ${level}`;
  b.textContent = text;
  b.classList.remove('hidden');
  clearTimeout(b._t);
  b._t = setTimeout(() => b.classList.add('hidden'), duration);
}

export function setNetStatus(online, mode) {
  const dot = $('netDot');
  const text = $('netText');
  if (online) {
    dot.classList.remove('offline');
    dot.classList.add('online');
    text.textContent = `云端在线 · 大模型: 豆包`;
  } else {
    dot.classList.remove('online');
    dot.classList.add('offline');
    text.textContent = `云端离线 · 车端小模型: OpenClaw`;
  }
  // AI mode panel
  const mp = $('aiMode');
  if (mp) {
    if (online) mp.classList.remove('offline');
    else mp.classList.add('offline');
    mp.innerHTML = online
      ? `<div class="ai-row"><span class="ai-dot"></span><span>云端大模型 (豆包) · 智能调度中</span></div>
         <div class="ai-row"><span class="ai-dot small"></span><span>车端小模型 (OpenClaw) · 待机</span></div>`
      : `<div class="ai-row"><span class="ai-dot offline"></span><span>云端大模型 (豆包) · 已离线</span></div>
         <div class="ai-row"><span class="ai-dot small"></span><span>车端小模型 (OpenClaw) · 接管中</span></div>`;
  }
}

export function updateVehicleCards(vehicles, onSelect) {
  const list = $('vehicleList');
  if (!list) return;
  list.innerHTML = '';
  vehicles.forEach(v => {
    const card = document.createElement('div');
    card.className = 'vehicle-card';
    if (v.selected) card.classList.add('selected');
    const stateLabel = stateText(v.state);
    const stateClass = stateClassOf(v);
    const colorStr = '#' + v.color.toString(16).padStart(6, '0');
    card.innerHTML = `
      <div class="vh-head">
        <span class="vh-name" style="color:${colorStr}">● ${v.name}</span>
        <span class="vh-status ${stateClass}">${stateLabel}</span>
      </div>
      <div class="vh-meter">⚡<div class="bar"><div class="bat" style="width:${v.battery.toFixed(0)}%"></div></div><span>${v.battery.toFixed(0)}%</span></div>
      <div class="vh-meter">💧<div class="bar"><div class="water" style="width:${v.water.toFixed(0)}%"></div></div><span>${v.water.toFixed(0)}%</span></div>
      <div class="vh-meter">🧴<div class="bar"><div class="clean" style="width:${v.detergent.toFixed(0)}%"></div></div><span>${v.detergent.toFixed(0)}%</span></div>
      <div class="vh-task">区域: ${v.zoneIds.join(',') || '-'} · ${v.taskText}</div>
    `;
    card.onclick = () => onSelect && onSelect(v);
    list.appendChild(card);
  });
}

function stateText(s) {
  return ({
    idle: '待机',
    toAisle: '行驶中',
    cleaningRow: '清扫中',
    toSupply: '前往补给',
    atSupply: '补给中',
    returnToBreakpoint: '返回断点',
    paused: '已暂停',
    offline: '离线作业'
  })[s] || s;
}

function stateClassOf(v) {
  if (v.paused) return 'danger';
  if (v.state === 'cleaningRow') return '';
  if (v.state === 'toSupply' || v.state === 'atSupply' || v.state === 'returnToBreakpoint') return 'warn';
  return '';
}

export function updateKPIs(sim) {
  const cov = sim.getCoverage();
  $('coverageBar').style.width = (cov.ratio * 100).toFixed(1) + '%';
  $('coverageText').textContent = (cov.ratio * 100).toFixed(1) + '%';
  $('kpiCleaned').textContent = cov.done;
  $('kpiTotal').textContent = cov.total;
  $('kpiSupply').textContent = sim.vehicles.reduce((s, v) => s + v.supplyCount, 0);
  $('kpiAlerts').textContent = sim.eventCount;

  $('envWind').textContent = sim.envWind.toFixed(1);
  $('envIrr').textContent = sim.envIrr.toFixed(0);
  $('envTemp').textContent = sim.envTemp.toFixed(1);
  $('envPanel').textContent = sim.envPanel.toFixed(1);
}

export function showInfoCard(html, x, y) {
  const c = $('infoCard');
  if (!c) return;
  c.innerHTML = html;
  c.style.left = (x + 14) + 'px';
  c.style.top = (y + 14) + 'px';
  c.classList.remove('hidden');
}

export function hideInfoCard() {
  $('infoCard').classList.add('hidden');
}

export function showReport(rep) {
  const m = $('reportModal');
  const c = $('reportContent');
  c.innerHTML = `
    <div class="rep-row"><span>累计作业时长</span><b>${rep.duration} s</b></div>
    <div class="rep-row"><span>覆盖率</span><b>${rep.coverage}%</b></div>
    <div class="rep-row"><span>已清扫板数 / 总板数</span><b>${rep.cleaned} / ${rep.total}</b></div>
    <div class="rep-row"><span>剩余未完成</span><b>${rep.remaining}</b></div>
    <div class="rep-row"><span>剩余重污染板</span><b>${rep.heavy}</b></div>
    <div class="rep-row"><span>清扫总面积</span><b>${rep.area} ㎡</b></div>
    <div class="rep-row"><span>预计恢复发电收益</span><b>¥ ${rep.earnings} / 日</b></div>
    <div class="rep-row"><span>补给次数</span><b>${rep.supply}</b></div>
    <div class="rep-row"><span>异常事件</span><b>${rep.alerts}</b></div>
    <div class="rep-row"><span>当前 AI 模式</span><b>${rep.aiMode}</b></div>
    <h3>各车辆汇总</h3>
    ${rep.vehicles.map(v => `
      <div class="rep-row"><span>${v.name}</span>
        <b>清 ${v.cleaned} | 补 ${v.supply} | ⚡${v.bat}% 💧${v.water}% 🧴${v.detergent}%</b>
      </div>`).join('')}
    <h3>巡检建议</h3>
    <div style="font-size:12px;color:var(--text-dim);line-height:1.6;padding:6px 0">
      · 区域 A 重污染分布偏多，建议下一轮加密清扫；<br/>
      · 检测到风速波动 ${rep.duration}s 内最高 ${(Math.random()*3+5).toFixed(1)} m/s，建议关注阵风；<br/>
      · 推荐启用车端小模型预蒸馏的灰尘识别 v2.3，提升边缘判别精度。
    </div>
  `;
  m.classList.remove('hidden');
}

export function hideReport() {
  $('reportModal').classList.add('hidden');
}

export function setCamButtonActive(name) {
  document.querySelectorAll('.cam-btn').forEach(b => {
    if (b.dataset.cam === name) b.classList.add('active');
    else b.classList.remove('active');
  });
}
