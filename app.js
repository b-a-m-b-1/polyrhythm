'use strict';

const $ = (id) => document.getElementById(id);
const beats = [$('beats-a'), $('beats-b')];
const pads = [$('pad-upper'), $('pad-lower')];
const rightHandKeys = new Set([
  'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash',
  'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote',
  'KeyM', 'Comma', 'Period', 'Slash', 'IntlRo',
]);
const leftHandKeys = new Set([
  'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT',
  'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG',
  'IntlBackslash', 'KeyZ', 'KeyX', 'KeyC', 'KeyV',
]);
const toggles = [...document.querySelectorAll('.sound-toggle')];
const presets = [...document.querySelectorAll('[data-ratio]')];
const laneNames = ['Верхний голос', 'Нижний голос'];
const playPaths = { start: 'M6 3.5 16 10 6 16.5Z', stop: 'M5 5h10v10H5Z' };
const storageKey = 'polyrhythm-trainer.settings.v1';
const ratioLimits = [1, 12];
const tempoLimits = [30, 600];
const storedTempoLimits = [tempoLimits[0], 700];
const accelerationLimits = { step: [1, 20], cycles: [1, 64], target: tempoLimits };
const accelerationDefaults = { enabled: false, step: 5, cycles: 4, target: 100 };
const accelerationFields = Object.keys(accelerationLimits);
const raceWindow = 4;
const beatsPerCycle = ([a, b]) => a + b;
const numberIn = (number, [min, max]) => Number.isInteger(number) && number >= min && number <= max;
const clamp = (number, min, max) => Math.min(max, Math.max(min, number));

function recoverSettings() {
  const defaults = { ratio: [3, 2], bpm: 60, volume: 70, audible: [true, true], swapped: false, soundsSwapped: false, acceleration: { ...accelerationDefaults } };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && Array.isArray(saved.ratio) && saved.ratio.length === 2 &&
        saved.ratio.every((number) => numberIn(number, ratioLimits)) &&
        numberIn(saved.bpm, storedTempoLimits) && numberIn(saved.volume, [0, 100]) &&
        Array.isArray(saved.audible) && saved.audible.length === 2 &&
        saved.audible.every((setting) => typeof setting === 'boolean')) {
      const acceleration = defaults.acceleration;
      acceleration.enabled = saved.acceleration?.enabled === true;
      for (const field of accelerationFields) {
        const value = saved.acceleration?.[field];
        const limits = field === 'target' ? storedTempoLimits : accelerationLimits[field];
        if (numberIn(value, limits)) acceleration[field] = value;
      }
      acceleration.target = Math.min(acceleration.target, tempoLimits[1]);
      return {
        ...saved, bpm: Math.min(saved.bpm, tempoLimits[1]),
        swapped: saved.swapped === true, soundsSwapped: saved.soundsSwapped === true, acceleration,
      };
    }
  } catch {
    // The trainer also works with browser storage disabled.
  }
  return defaults;
}

const settings = recoverSettings();
const rowIndex = (index) => settings.swapped ? 1 - index : index;
let mode = 'listen';
let audio;
let master;
let audioReady;
let run = null;
let startPending = false;
let requestId = 0;
let practiceScores = freshScores();
let markers = [[], []];
const feedbackTimers = [];

function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* Optional storage. */ }
}

function freshScores(countIn = 0) {
  return settings.ratio.map((amount) => ({ hits: 0, misses: 0, extras: 0, error: 0, next: countIn * amount, matched: new Map() }));
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function renderRatio() {
  const [a, b] = [settings.ratio[rowIndex(0)], settings.ratio[rowIndex(1)]];
  $('studio').toggleAttribute('data-swapped', settings.swapped);
  $('ratio-a').textContent = a;
  $('ratio-b').textContent = b;
  $('custom-a').value = a;
  $('custom-b').value = b;
  for (const button of presets) button.setAttribute('aria-pressed', button.dataset.ratio === `${a}:${b}`);
  $('race-rule').textContent = `Забег закончится, если за последние четыре цикла одна из рук превысит свой порог ошибок. Левая — ${2 * b}, правая — ${2 * a}. Считаются пропуски и лишние удары.`;

  const divisions = a * b / gcd(a, b);
  const positions = new Map();
  markers = settings.ratio.map((amount, lane) => {
    const row = rowIndex(lane);
    const nodes = Array.from({ length: amount }, (_, index) => {
      const step = index * divisions / amount;
      const mark = document.createElement('span');
      mark.className = 'beat';
      mark.style.left = `${100 * index / amount}%`;
      positions.set(step, (positions.get(step) ?? 0) | (1 << row));
      return mark;
    });
    beats[row].replaceChildren(...nodes);
    return nodes;
  });
  $('grid').parentElement.classList.toggle('dense', Math.max(a, b) >= 8);
  const guides = divisions <= 24 ? Array.from({ length: divisions + 1 }, (_, index) => index) : [...positions.keys(), divisions];
  $('grid').replaceChildren(...guides.map((position) => {
    const line = document.createElement('span');
    line.className = position === 0 || position === divisions ? 'guide edge' : 'guide';
    line.style.left = `${100 * position / divisions}%`;
    return line;
  }));

  $('exercise-heading').textContent = `Как разучить ${a} : ${b}`;
  $('exercise-text').textContent = a === 3 && b === 2
    ? 'Держите два ровных удара левой рукой. Ударьте обеими руками в начале, затем правой, левой и снова правой. Паузы между этими четырьмя ударами различаются.'
    : 'Начните с нижнего голоса. Затем добавьте верхний, сохраняя ровные интервалы в каждом голосе. Метки в одной колонке означают одновременный удар.';
  const stepLabels = { 1: 'Верхний', 2: 'Нижний', 3: 'Оба' };
  const stepClasses = { [1 << rowIndex(1)]: 'peach', 3: 'both' };
  $('sequence').replaceChildren(...[...positions].sort(([first], [second]) => first - second).map(([, lanes]) => {
    const step = document.createElement('span');
    step.className = stepClasses[lanes] ? `step ${stepClasses[lanes]}` : 'step';
    step.textContent = stepLabels[lanes];
    return step;
  }));
}

function showTempo(bpm) {
  const output = $('bpm');
  if (output.textContent !== String(bpm)) output.textContent = bpm;
}

function renderSettings() {
  const { acceleration } = settings;
  const racing = mode === 'race';
  const speedingUp = racing || acceleration.enabled;
  const voice = settings.swapped ? 'верхнего голоса' : 'нижнего голоса';
  const tempoLabel = `${speedingUp ? 'Начальный темп' : 'Темп'} ${voice}`;
  const showCurrent = !!run && speedingUp;
  $('tempo-heading').textContent = showCurrent ? `Текущий темп ${voice}` : tempoLabel;
  $('starting-tempo').hidden = !showCurrent;
  $('starting-tempo').textContent = `Начальный темп · ${settings.bpm} BPM`;
  $('tempo').setAttribute('aria-label', `${tempoLabel}, ударов в минуту`);
  $('tempo').value = settings.bpm;
  showTempo(showCurrent ? sectionAtTime(run, audibleTime()).bpm : settings.bpm);
  $('slower').disabled = settings.bpm <= tempoLimits[0];
  $('faster').disabled = settings.bpm >= tempoLimits[1];
  $('volume').value = settings.volume;
  $('volume-value').textContent = `${settings.volume}%`;
  $('swap-rows').disabled = racing && !!(run || startPending);
  $('swap-sounds').setAttribute('aria-pressed', settings.soundsSwapped);
  for (const button of toggles) button.setAttribute('aria-pressed', settings.audible[rowIndex(Number(button.dataset.position))]);
  $('accel-enabled').checked = acceleration.enabled;
  $('accel-enabled').disabled = !!(run || startPending);
  $('accel-toggle').hidden = racing;
  $('race-accel-heading').hidden = !racing;
  $('accel-options').hidden = !speedingUp;
  $('accel-target').hidden = racing;
  $('accel-target-label').hidden = racing;
  $('accel-note').hidden = racing || acceleration.target > settings.bpm;
  for (const field of accelerationFields) {
    const input = $(`accel-${field}`);
    if (document.activeElement !== input) input.value = acceleration[field];
    input.disabled = !!(run || startPending);
  }
}

function renderScore() {
  for (const position of [0, 1]) {
    const score = practiceScores[rowIndex(position)];
    const total = score.hits + score.misses + score.extras;
    $(`accuracy-${position}`).textContent = total ? `${Math.round(100 * score.hits / total)}% · попаданий ${score.hits}` : 'Пока без оценки';
    $(`misses-${position}`).textContent = `Пропуски ${score.misses} · Лишние ${score.extras}`;
    $(`offset-${position}`).textContent = score.hits ? `Среднее отклонение ${Math.round(1000 * score.error / score.hits)} мс` : '';
  }
}

function resetScore(countIn = 0) {
  practiceScores = freshScores(countIn);
  renderScore();
}

for (const position of [1, 0]) {
  const card = document.createElement('div');
  card.className = 'result';
  const title = document.createElement('h3');
  title.textContent = laneNames[position];
  card.append(title);
  for (const field of ['accuracy', 'misses', 'offset']) {
    const detail = document.createElement('p');
    detail.id = `${field}-${position}`;
    card.append(detail);
  }
  $('results').append(card);
}

function setStatus(message) {
  if ($('status').textContent !== message) $('status').textContent = message;
}

function setMobilePlayback(active) {
  if (!navigator.maxTouchPoints || !navigator.audioSession) return;
  try {
    const type = active ? 'playback' : 'auto';
    if (navigator.audioSession.type !== type) navigator.audioSession.type = type;
  } catch { /* The browser may restrict its audio session. */ }
}

async function prepareAudio() {
  if (audioReady) return audioReady;
  if (audio?.state === 'interrupted') {
    audio.close().catch(() => {});
    audio = undefined;
  }
  if (!audio || audio.state === 'closed') {
    const Audio = window.AudioContext ?? window.webkitAudioContext;
    if (!Audio) throw new Error('Веб-аудио недоступно');
    const context = new Audio();
    audio = context;
    master = context.createGain();
    master.gain.value = settings.volume / 100;
    master.connect(context.destination);
    context.addEventListener('statechange', () => {
      if (audio === context && run && context.state !== 'running') {
        stop('Звук прерван. Нажмите «Запустить».');
      }
    });
  }
  if (audio.state === 'running') return;

  const context = audio;
  let deadline;
  audioReady = Promise.race([
    context.resume(),
    new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Звук не запустился вовремя')), 2000);
    }),
  ]).then(() => {
    if (context.state !== 'running') throw new Error('Звук недоступен');
  }).catch((error) => {
    if (audio === context && context.state !== 'running') {
      audio = undefined;
      master = undefined;
      context.close().catch(() => {});
    }
    throw error;
  }).finally(() => {
    clearTimeout(deadline);
    audioReady = undefined;
  });
  return audioReady;
}

function audibleTime() {
  const timestamp = audio.getOutputTimestamp?.();
  if (timestamp?.performanceTime > 0) {
    return Math.min(audio.currentTime, timestamp.contextTime + (performance.now() - timestamp.performanceTime) / 1000);
  }
  return audio.currentTime - (audio.baseLatency || 0) - (audio.outputLatency || 0);
}

function clickSound(lane, time, accent, destination, playedByUser = false) {
  const note = audio.createOscillator();
  const envelope = audio.createGain();
  const high = lane === (settings.soundsSwapped ? 1 : 0);
  const frequency = high ? 1080 : 265;
  const length = high ? .045 : .066;
  note.type = high ? 'triangle' : 'sine';
  note.frequency.setValueAtTime(frequency * (accent ? 1.16 : 1), time);
  note.frequency.exponentialRampToValueAtTime(frequency * .67, time + length);
  const gain = playedByUser ? .21 : (accent ? .36 : .28);
  envelope.gain.setValueAtTime(.0001, time);
  envelope.gain.exponentialRampToValueAtTime(gain, time + .002);
  envelope.gain.exponentialRampToValueAtTime(.0001, time + length);
  note.connect(envelope).connect(destination);
  note.start(time);
  note.stop(time + length + .006);
}

function makeTempoSection(start, firstCycle, bpm, ratio, acceleration, countIn = 0) {
  const cycleLength = 60 * ratio[1] / bpm;
  const intervals = ratio.map((amount) => cycleLength / amount);
  const tolerances = intervals.map((interval) => Math.min(.16, interval * .32, Math.max(.045, interval * .19)));
  const cycles = bpm < acceleration.target ? acceleration.cycles + countIn : Infinity;
  return {
    start, end: start + cycleLength * cycles, firstCycle, endCycle: firstCycle + cycles,
    bpm, cycleLength, intervals, tolerances,
  };
}

function sectionAt(session, value, startKey, endKey) {
  const { sections, acceleration, ratio } = session;
  let latest = sections.at(-1);
  while (value >= latest[endKey]) {
    const bpm = Math.min(latest.bpm + acceleration.step, acceleration.target);
    latest = makeTempoSection(latest.end, latest.endCycle, bpm, ratio, acceleration);
    sections.push(latest);
  }
  return sections.findLast((part) => part[startKey] <= value) ?? sections[0];
}

function sectionAtTime(session, time) {
  return sectionAt(session, time, 'start', 'end');
}

function sectionAtCycle(session, cycle) {
  return sectionAt(session, cycle, 'firstCycle', 'endCycle');
}

function startOfCycle(session, cycle) {
  const section = sectionAtCycle(session, cycle);
  return section.start + (cycle - section.firstCycle) * section.cycleLength;
}

function beatIndexAt(section, time, lane, amount) {
  return section.firstCycle * amount + (time - section.start) / section.intervals[lane];
}

function beatAtIndex(session, lane, index) {
  const amount = session.ratio[lane];
  const section = sectionAtCycle(session, Math.floor(index / amount));
  return {
    time: section.start + (index - section.firstCycle * amount) * section.intervals[lane],
    tolerance: section.tolerances[lane],
  };
}

function schedule(session) {
  const now = audio.currentTime;
  const section = sectionAtTime(session, now);
  for (const [lane, amount] of session.ratio.entries()) {
    // Skip stale events when the browser has delayed the scheduler.
    let index = Math.max(session.nextBeat[lane], Math.ceil(beatIndexAt(section, now, lane, amount)));
    let beat = beatAtIndex(session, lane, index);
    while (beat.time < now + .11) {
      if (settings.audible[lane]) clickSound(lane, beat.time, index % amount === 0, session.trackGains[lane]);
      beat = beatAtIndex(session, lane, ++index);
    }
    session.nextBeat[lane] = index;
  }
}

function settleMisses(session, now) {
  if (!session.countIn) return;
  let changed = false;
  for (const [lane, score] of practiceScores.entries()) {
    let beat = beatAtIndex(session, lane, score.next);
    while (now > beat.time + beat.tolerance) {
      if (!score.matched.delete(score.next++)) {
        score.misses++;
        if (session.race) session.race.cycleErrors[lane]++;
        changed = true;
      }
      beat = beatAtIndex(session, lane, score.next);
    }
  }
  if (changed) renderScore();
}

function finishRace(session, windowErrors) {
  const race = session.race;
  const finalCycle = session.countIn + race.completed - 1;
  const peak = sectionAtCycle(session, finalCycle).bpm;
  const expected = race.completed * beatsPerCycle(session.ratio);
  stop('Забег завершён', race.cycleEnd);
  for (const score of practiceScores) {
    // At the boundary, any remaining matches are early presses for the next cycle.
    for (const error of score.matched.values()) {
      score.hits--;
      score.error -= error;
    }
    score.matched.clear();
  }
  renderScore();
  const [upper, lower] = [rowIndex(0), rowIndex(1)];
  const misses = practiceScores[0].misses + practiceScores[1].misses;
  const extras = practiceScores[0].extras + practiceScores[1].extras;
  const hits = expected - misses;
  $('race-ratio').textContent = `${session.ratio[upper]} : ${session.ratio[lower]}`;
  $('race-peak').textContent = peak;
  $('race-hand').textContent = settings.swapped ? 'Правая рука · верхняя строка' : 'Левая рука · нижняя строка';
  $('race-start').textContent = `${session.sections[0].bpm} BPM`;
  $('race-cycles').textContent = race.completed;
  const accuracy = Math.round(100 * hits / (expected + extras));
  $('race-accuracy').textContent = `${accuracy}%`;
  $('race-accuracy-meter').value = accuracy;
  $('race-hits').textContent = hits;
  $('race-misses').textContent = misses;
  $('race-extras').textContent = extras;
  const exceeded = windowErrors.map((errors, lane) => errors > race.errorLimits[lane]);
  $('race-reason').textContent = exceeded.every(Boolean)
    ? 'Обе руки превысили порог за последние четыре цикла.'
    : `${exceeded[upper] ? 'Правая' : 'Левая'} рука превысила порог за последние четыре цикла.`;
  for (const [hand, lane] of [['left', lower], ['right', upper]]) {
    const detail = $(`race-errors-${hand}`);
    detail.textContent = `Ошибок ${windowErrors[lane]} · порог ${race.errorLimits[lane]}`;
    detail.toggleAttribute('data-exceeded', exceeded[lane]);
  }
  $('race-result').showModal();
}

function updateScore(session, now) {
  const race = session.race;
  if (race) {
    while (now >= race.cycleEnd) {
      // Finish the old cycle before counting presses and misses in the new one.
      settleMisses(session, race.cycleEnd);
      race.completed++;
      race.recentErrors.push(race.cycleErrors);
      if (race.recentErrors.length > raceWindow) race.recentErrors.shift();
      if (race.recentErrors.length === raceWindow) {
        const windowErrors = race.errorLimits.map((_, lane) => race.recentErrors.reduce((sum, errors) => sum + errors[lane], 0));
        if (windowErrors.some((errors, lane) => errors > race.errorLimits[lane])) {
          finishRace(session, windowErrors);
          return true;
        }
      }
      race.cycleErrors = [0, 0];
      race.cycleEnd = startOfCycle(session, session.countIn + race.completed + 1);
    }
  }
  settleMisses(session, now);
  return false;
}

function animate(session) {
  if (run !== session) return;
  const now = audibleTime();
  if (updateScore(session, now)) return;
  const section = sectionAtTime(session, now);
  showTempo(section.bpm);
  const elapsed = Math.max(0, now - section.start);
  const phase = elapsed % section.cycleLength / section.cycleLength;
  $('playhead').style.left = `${phase * 100}%`;
  for (const [lane, interval] of section.intervals.entries()) {
    const index = Math.floor(elapsed / interval + 1e-8);
    const inPulse = now >= section.start && elapsed - index * interval < Math.min(.13, interval * .72);
    const active = inPulse ? markers[lane][index % session.ratio[lane]] : null;
    if (active !== session.active[lane]) {
      session.active[lane]?.classList.remove('active');
      active?.classList.add('active');
      session.active[lane] = active;
    }
  }
  const muted = settings.volume === 0 || !settings.audible.some(Boolean);
  const label = mode === 'listen' ? (muted ? 'Звук выключен в настройках' : 'Звучат дорожки') : now < session.scoringStart ? 'Вводный цикл' : 'Отстукивайте ритм';
  setStatus(settings.acceleration.enabled || session.race ? `${label} · ${section.bpm} BPM` : label);
  session.frame = requestAnimationFrame(() => animate(session));
}

function stop(message = 'Остановлено', scoreTime) {
  requestId++;
  startPending = false;
  if (run) {
    settleMisses(run, scoreTime ?? audibleTime());
    clearInterval(run.timer);
    cancelAnimationFrame(run.frame);
    run.bus.disconnect();
    for (const active of run.active) active?.classList.remove('active');
    run = null;
  }
  $('playhead').style.left = '0%';
  $('studio').classList.remove('running');
  $('play-label').textContent = mode === 'race' ? 'Начать забег' : 'Запустить';
  $('play-icon').setAttribute('d', playPaths.start);
  setMobilePlayback(false);
  renderSettings();
  setStatus(message);
}

async function togglePlayback() {
  if (run || startPending) {
    stop();
    return;
  }
  startPending = true;
  renderSettings();
  setStatus('Подключаем звук…');
  const thisRequest = ++requestId;
  try {
    setMobilePlayback(true);
    await prepareAudio();
    if (requestId !== thisRequest) return;
    const start = audio.currentTime + .065;
    const countIn = mode === 'listen' ? 0 : 1;
    const racing = mode === 'race';
    const { ratio, bpm } = settings;
    const acceleration = { ...settings.acceleration };
    if (racing) acceleration.target = Infinity;
    else if (!acceleration.enabled) acceleration.target = bpm;
    const firstSection = makeTempoSection(start, 0, bpm, ratio, acceleration, countIn);
    const bus = audio.createGain();
    bus.connect(master);
    const trackGains = settings.audible.map((audible) => {
      const track = audio.createGain();
      track.gain.value = audible ? 1 : 0;
      track.connect(bus);
      return track;
    });
    resetScore(countIn);
    const session = {
      bus, trackGains, sections: [firstSection], ratio, acceleration, countIn,
      nextBeat: [0, 0], active: [null, null],
      scoringStart: start + countIn * firstSection.cycleLength,
    };
    if (racing) {
      session.race = {
        cycleEnd: startOfCycle(session, countIn + 1), completed: 0,
        cycleErrors: [0, 0], recentErrors: [], errorLimits: ratio.map((amount) => amount * 2),
      };
    }
    run = session;
    renderSettings();
    $('studio').classList.add('running');
    $('play-label').textContent = 'Остановить';
    $('play-icon').setAttribute('d', playPaths.stop);
    schedule(session);
    session.timer = setInterval(() => schedule(session), 25);
    animate(session);
  } catch {
    if (requestId === thisRequest) stop('Не удалось запустить звук. Нажмите «Запустить» ещё раз.');
  } finally {
    if (requestId === thisRequest) startPending = false;
  }
}

function showFeedback(lane, feedback) {
  clearTimeout(feedbackTimers[lane]);
  pads[lane].dataset.feedback = feedback;
  const duration = feedback === 'extra' ? 260 : 170;
  feedbackTimers[lane] = setTimeout(() => delete pads[lane].dataset.feedback, duration);
}

function tap(position) {
  const lane = rowIndex(position);
  const session = run;
  const now = session ? audibleTime() : 0;
  if (session && updateScore(session, now)) return;
  prepareAudio().then(() => clickSound(lane, audio.currentTime + .002, false, master, true)).catch(() => {
    setStatus('Звук недоступен.');
  });
  if (!session || now < session.scoringStart - session.sections[0].tolerances[lane]) {
    showFeedback(position, 'tap');
    return;
  }

  const score = practiceScores[lane];
  const section = sectionAtTime(session, now);
  const index = Math.round(beatIndexAt(section, now, lane, session.ratio[lane]));
  const beat = beatAtIndex(session, lane, index);
  const error = Math.abs(now - beat.time);
  if (index >= score.next && error <= beat.tolerance && !score.matched.has(index)) {
    score.matched.set(index, error);
    score.hits++;
    score.error += error;
    showFeedback(position, 'hit');
  } else if (session.race && now < session.scoringStart) {
    showFeedback(position, 'tap');
  } else {
    score.extras++;
    if (session.race) session.race.cycleErrors[lane]++;
    showFeedback(position, 'extra');
  }
  renderScore();
}

function setMode(selected) {
  if (selected === mode) return;
  const reset = mode === 'race' || selected === 'race';
  mode = selected;
  stop('Готово к запуску');
  if (reset) resetScore();
  const practicing = selected !== 'listen';
  $('studio').dataset.mode = mode;
  for (const id of ['listen', 'practice', 'race']) $(id).setAttribute('aria-pressed', selected === id);
  $('race-rule').hidden = selected !== 'race';
  $('pads').hidden = !practicing;
  $('scorecard').hidden = !practicing;
  $('score-note').textContent = selected === 'race' ? 'Зачёт начинается после вводного цикла.' : 'После вводного цикла отстукивайте один голос или оба. У каждого свой счёт.';
}

function chooseRatio(upper, lower) {
  const rows = [upper, lower];
  const [a, b] = [rows[rowIndex(0)], rows[rowIndex(1)]];
  if (settings.ratio[0] === a && settings.ratio[1] === b) return;
  stop('Готово к запуску');
  settings.ratio = [a, b];
  renderRatio();
  resetScore();
  persist();
}

function chooseTempo(value) {
  const tempo = clamp(value, ...tempoLimits);
  if (tempo === settings.bpm) return;
  if (run || startPending) stop('Темп изменён. Запустите снова.');
  settings.bpm = tempo;
  renderSettings();
  resetScore();
  persist();
}

for (const button of presets) {
  button.addEventListener('click', () => chooseRatio(...button.dataset.ratio.split(':').map(Number)));
}
$('custom-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const values = [$('custom-a').valueAsNumber, $('custom-b').valueAsNumber];
  if (values.every((number) => numberIn(number, ratioLimits))) chooseRatio(...values);
});
$('swap-rows').addEventListener('click', () => {
  settings.swapped = !settings.swapped;
  renderRatio();
  renderSettings();
  renderScore();
  persist();
});
$('swap-sounds').addEventListener('click', () => {
  settings.soundsSwapped = !settings.soundsSwapped;
  renderSettings();
  persist();
});
$('tempo').addEventListener('input', (event) => chooseTempo(event.target.valueAsNumber));
$('slower').addEventListener('click', () => chooseTempo(settings.bpm - 1));
$('faster').addEventListener('click', () => chooseTempo(settings.bpm + 1));
$('volume').addEventListener('input', (event) => {
  settings.volume = event.target.valueAsNumber;
  if (master) master.gain.setTargetAtTime(settings.volume / 100, audio.currentTime, .02);
  renderSettings();
  persist();
});
$('accel-enabled').addEventListener('change', (event) => {
  settings.acceleration.enabled = event.target.checked;
  renderSettings();
  persist();
});
for (const field of accelerationFields) {
  const input = $(`accel-${field}`);
  input.addEventListener('input', () => {
    const value = input.valueAsNumber;
    if (!numberIn(value, accelerationLimits[field])) return;
    settings.acceleration[field] = value;
    renderSettings();
    persist();
  });
  input.addEventListener('blur', () => { input.value = settings.acceleration[field]; });
}
for (const button of toggles) {
  button.addEventListener('click', () => {
    const lane = rowIndex(Number(button.dataset.position));
    settings.audible[lane] = !settings.audible[lane];
    if (run) run.trackGains[lane].gain.setTargetAtTime(settings.audible[lane] ? 1 : 0, audio.currentTime, .006);
    renderSettings();
    persist();
  });
}
for (const [position, button] of pads.entries()) {
  button.addEventListener('pointerdown', (event) => {
    if (event.button === 0) tap(position);
  });
  button.addEventListener('click', (event) => {
    if (event.detail === 0) tap(position);
  });
}
for (const id of ['listen', 'practice', 'race']) $(id).addEventListener('click', () => setMode(id));
$('play').addEventListener('click', togglePlayback);
$('race-again').addEventListener('click', () => {
  $('race-result').close();
  togglePlayback();
});
$('show-help').addEventListener('click', () => $('help').showModal());
document.addEventListener('keydown', (event) => {
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || $('help').open || $('race-result').open) return;
  if (event.target.closest('input, textarea, select, [contenteditable]')) return;
  const position = rightHandKeys.has(event.code) ? 0 : leftHandKeys.has(event.code) ? 1 : undefined;
  if (event.code === 'Space' && !event.target.closest('button, summary, a')) {
    event.preventDefault();
    togglePlayback();
  } else if (mode !== 'listen' && position !== undefined) {
    event.preventDefault();
    tap(position);
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (run || startPending)) stop('Остановлено при смене вкладки');
});

renderRatio();
renderSettings();
resetScore();
