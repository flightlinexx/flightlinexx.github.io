const byId = id => document.getElementById(id);
const canvas = byId('chart');
const ctx = canvas.getContext('2d');
const stake = byId('stake');
const action = byId('bet-action');
const target = byId('target');
const cash = byId('cash');
const dialog = byId('topup');
const presets = document.querySelectorAll('[data-stake]');
const formatter = new Intl.NumberFormat('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const displayCredits = cents => formatter.format(cents / 100);
const displayMultiplier = hundredths => (hundredths / 100).toFixed(2) + '×';
const random = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
const walletLimit = 1_000_000_000_000;
const storageKey = 'flightline-v1';
const nextMultiplierKey = 'flightline-next';

let saved = {};
try { saved = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch {}
let balance = Number.isSafeInteger(saved.balance) && saved.balance >= 0 ? saved.balance : 100000;
let history = Array.isArray(saved.history) ? saved.history.filter(n => Number.isInteger(n) && n >= 100 && n <= 3000).slice(0, 16) : [];
let round = Number.isSafeInteger(saved.round) && saved.round > 0 ? saved.round : 1;
let phase = 'open';
let queued = null;
let active = null;
let deadline = 0;
const bettingTime = 5000;
const resultTime = 2500;
const climbSeconds = 6.5;
const climbPower = 1.15;

function multiplierAt(seconds) {
  const climb = seconds / climbSeconds;
  return 2 ** (climb ** climbPower);
}

function secondsTo(multiplier) {
  return climbSeconds * Math.log2(multiplier / 100) ** (1 / climbPower);
}
if (saved.queued && Number.isSafeInteger(saved.queued.amount) && saved.queued.amount > 0 && saved.queued.amount <= walletLimit) {
  balance += saved.queued.amount;
}
let crash = 100;
let shown = 100;
let start = 0;
let elapsed = 0;
let frame;

function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify({balance, history, round, queued})); } catch {}
  byId('balance').textContent = displayCredits(balance);
}

function planCrash() {
  const bucket = random();
  let multiplier = 100;
  if (bucket >= .998) multiplier = 1001 + Math.floor(random() ** 2 * 2000);
  else if (bucket >= .90) multiplier = 201 + Math.floor(random() ** 2 * 800);
  else if (bucket >= .02) multiplier = 101 + Math.floor(random() * 100);
  try { localStorage.setItem(nextMultiplierKey, String(multiplier)); } catch {}
  return multiplier;
}

let upcomingCrash = planCrash();

function renderHistory() {
  function makeResult(value, tag) {
    const item = document.createElement(tag);
    item.className = value <= 150 ? 'result low' : value >= 300 ? 'result high' : 'result';
    item.textContent = displayMultiplier(value);
    return item;
  }

  const strip = byId('history');
  if (history.length) {
    strip.replaceChildren(...history.slice(0, 8).map(value => makeResult(value, 'span')));
  } else {
    const empty = document.createElement('span');
    empty.className = 'empty';
    empty.textContent = 'No recent results';
    strip.replaceChildren(empty);
  }
  byId('history-empty').hidden = history.length > 0;
  byId('history-list').replaceChildren(...history.map(value => makeResult(value, 'li')));
}

byId('show-history').addEventListener('click', () => byId('history-dialog').showModal());

function notice(message, error = false) {
  byId('notice').textContent = message;
  byId('notice').classList.toggle('error', error);
}

function render() {
  byId('round').textContent = 'Round ' + round;
  byId('phase').textContent = {open: 'BETTING OPEN', flying: 'IN FLIGHT', ended: 'CRASHED'}[phase];
  byId('phase').classList.toggle('ended', phase === 'ended');
  byId('multiplier').classList.toggle('ended', phase === 'ended');
  byId('multiplier').textContent = displayMultiplier(shown);
  const editable = !queued;
  stake.disabled = !editable;
  target.disabled = !editable;
  presets.forEach(button => { button.disabled = !editable; });
  action.textContent = queued ? 'Cancel queued bet' : phase === 'open' ? 'Place bet' : 'Bet next round';
  cash.hidden = phase !== 'flying' || !active || !!active.payout || !!active.target;
  if (!cash.hidden) {
    cash.textContent = 'Cash out · ' + displayCredits(Math.floor(active.amount * shown / 100));
  }
  if (phase === 'open') {
    byId('caption').textContent = 'Next flight in ' + Math.max(0, Math.ceil((deadline - performance.now()) / 1000)) + 's';
  }
  drawChart();
}

function drawChart() {
  const {width, height} = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const left = 51, right = width - 23, top = 22, bottom = height - 33;
  const seconds = Math.max(8, Math.ceil(elapsed / 4) * 4);
  const span = Math.max(1, 2 ** Math.ceil(Math.log2(shown / 100 - 1 || 1)));
  ctx.font = '11px monospace';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const x = left + (right - left) * i / 4;
    const y = bottom - (bottom - top) * i / 4;
    ctx.strokeStyle = '#303136';
    ctx.beginPath();
    ctx.moveTo(left, y); ctx.lineTo(right, y);
    ctx.moveTo(x, top); ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.fillStyle = '#b1b2b6';
    ctx.textAlign = 'right';
    ctx.fillText(Number((1 + span * i / 4).toFixed(2)) + '×', left - 6, y + 4);
    ctx.textAlign = 'center';
    ctx.fillText((seconds * i / 4) + 's', x, bottom + 19);
  }
  const points = [];
  for (let i = 0; i <= 60; i++) {
    const t = elapsed * i / 60;
    const multiplier = i === 60 ? shown / 100 : multiplierAt(t);
    points.push([left + (right - left) * t / seconds, bottom - (bottom - top) * (multiplier - 1) / span]);
  }
  const [x, y] = points.at(-1);
  const color = phase === 'ended' ? '#ffa594' : '#ffd27a';
  ctx.beginPath();
  points.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.lineTo(x, bottom);
  ctx.lineTo(left, bottom);
  ctx.closePath();
  const fill = ctx.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, color + '40');
  fill.addColorStop(1, color + '08');
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function settle(multiplier) {
  active.payout = Math.floor(active.amount * multiplier / 100);
  balance += active.payout;
  persist();
  byId('active').textContent = 'Cashed out at ' + displayMultiplier(multiplier) + ' · +' + displayCredits(active.payout) + ' returned';
}

function tick(now) {
  if (phase !== 'flying') return;
  const crashTime = secondsTo(crash);
  elapsed = Math.min(crashTime, Math.max(0, (now - start) / 1000));
  if (active?.target && !active.payout && active.target <= crash &&
      elapsed >= secondsTo(active.target)) {
    settle(active.target);
  }
  if (elapsed >= crashTime) {
    cancelAnimationFrame(frame);
    shown = crash;
    phase = 'ended';
    history = [crash, ...history].slice(0, 16);
    persist();
    renderHistory();
    byId('caption').textContent = 'Crashed at ' + displayMultiplier(crash);
    if (active && !active.payout) byId('active').textContent = 'Crashed · ' + displayCredits(active.amount) + ' credits lost';
    render();
    setTimeout(() => {
      round++;
      phase = 'open';
      active = null;
      shown = 100;
      elapsed = 0;
      byId('active').textContent = 'Watching';
      persist();
      openBetting();
    }, resultTime);
    return;
  }
  shown = Math.max(100, Math.min(crash - 1, Math.floor(100 * multiplierAt(elapsed))));
  render();
}

function animate(now) {
  tick(now);
  if (phase === 'flying') frame = requestAnimationFrame(animate);
}

function openBetting() {
  deadline = performance.now() + bettingTime;
  const countdown = setInterval(render, 200);
  setTimeout(() => {
    clearInterval(countdown);
    active = queued;
    queued = null;
    persist();
    notice('Betting is open for the next round.');
    byId('active').textContent = active
      ? displayCredits(active.amount) + ' credits · ' + (active.target ? 'Auto at ' + displayMultiplier(active.target) : 'Manual cash-out')
      : 'Watching';
    crash = upcomingCrash;
    upcomingCrash = planCrash();
    phase = 'flying';
    start = performance.now();
    byId('caption').textContent = 'Round in flight';
    animate(start);
    if (active?.target && active.target < crash) {
      const currentBet = active;
      setTimeout(() => {
        if (active === currentBet) tick(performance.now());
      }, 1000 * secondsTo(active.target) + 10);
    }
    setTimeout(() => tick(performance.now()), 1000 * secondsTo(crash) + 10);
  }, bettingTime);
  render();
}

function updateEstimate() {
  const output = byId('estimate');
  const amount = Math.round(stake.valueAsNumber * 100);
  const multiplier = Math.round(target.valueAsNumber * 100);
  output.hidden = !stake.validity.valid || !target.validity.valid ||
    amount <= 0 || amount > walletLimit || !Number.isFinite(multiplier);
  if (!output.hidden) output.textContent = 'Returns ' + displayCredits(Math.floor(amount * multiplier / 100)) + ' credits at target';
}

stake.addEventListener('input', updateEstimate);
target.addEventListener('input', updateEstimate);
cash.addEventListener('click', () => {
  tick(performance.now());
  if (phase !== 'flying' || !active || active.target || active.payout) return;
  settle(shown);
  render();
});

byId('bet-form').addEventListener('submit', event => {
  event.preventDefault();
  if (queued) {
    balance += queued.amount;
    queued = null;
    notice('Queued bet cancelled.');
  } else {
    const amount = Math.round(stake.valueAsNumber * 100);
    const targetMultiplier = target.value === '' ? null : Math.round(target.valueAsNumber * 100);
    if (!Number.isSafeInteger(amount) || amount <= 0) return;
    if (amount > balance) return notice('Add credits or lower your stake.', true);
    if (amount > walletLimit) return notice('Use a stake of 10 billion credits or less.', true);
    if (targetMultiplier !== null && (!Number.isInteger(targetMultiplier) || targetMultiplier < 101 || targetMultiplier > 3000)) {
      return notice('Enter a target from 1.01× to 30.00×.', true);
    }
    balance -= amount;
    queued = {amount, target: targetMultiplier};
    const betRound = phase === 'open' ? round : round + 1;
    notice('Round ' + betRound + ' · ' + displayCredits(amount) + ' credits' + (targetMultiplier ? ' · Auto at ' + displayMultiplier(targetMultiplier) : ' · Manual'));
  }
  persist();
  render();
});

presets.forEach(button => button.addEventListener('click', () => { stake.value = button.dataset.stake; updateEstimate(); }));
const credit = byId('credit');
const creditError = byId('credit-error');
byId('add').addEventListener('click', () => {
  credit.value = '';
  creditError.textContent = '';
  dialog.showModal();
  credit.focus();
});
byId('close').addEventListener('click', () => dialog.close());
byId('random').addEventListener('click', () => { credit.value = (100 + Math.floor(random() * 4901)).toFixed(2); });
byId('topup-form').addEventListener('submit', event => {
  event.preventDefault();
  const amount = Math.round(credit.valueAsNumber * 100);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > walletLimit || balance + amount > Number.MAX_SAFE_INTEGER / 2) {
    creditError.textContent = 'Enter a positive amount up to 10 billion credits, within the wallet limit.';
    return;
  }
  balance += amount;
  persist();
  dialog.close();
});
new ResizeObserver(drawChart).observe(canvas);
persist();
renderHistory();
openBetting();
