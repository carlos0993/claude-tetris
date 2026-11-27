'use strict';

const COLS = 10;
const ROWS = 20;
const BLOCK = 30;

const COLORS = [
  null,
  '#4dd0e1', // I - cyan
  '#ffd54f', // O - yellow
  '#ba68c8', // T - purple
  '#81c784', // S - green
  '#e57373', // Z - red
  '#90caf9', // J - pale blue
  '#ffb74d', // L - orange
  '#a1887f', // N - tuerca (marrón metálico)
];

const PIECES = [
  null,
  [[0,0,0,0],[1,1,1,1],[0,0,0,0],[0,0,0,0]], // I
  [[2,2],[2,2]],                               // O
  [[0,3,0],[3,3,3],[0,0,0]],                  // T
  [[0,4,4],[4,4,0],[0,0,0]],                  // S
  [[5,5,0],[0,5,5],[0,0,0]],                  // Z
  [[6,0,0],[6,6,6],[0,0,0]],                  // J
  [[0,0,7],[7,7,7],[0,0,0]],                  // L
  [[8,8,8],[8,0,8],[8,8,8]],                  // N - tuerca (centro vacío)
];

const LINE_SCORES = [0, 100, 300, 500, 800];

// ---- Piezas especiales (Power-Ups) ----
const SPECIAL_EVERY = 5;     // cada cuántas líneas aparece una pieza especial
const BLOCK_POINTS = 10;     // puntos por bloque destruido (Bomba / Rayo), × nivel
const TINT_POINTS = 25;      // puntos por bloque disuelto con Tinte, × nivel
const FREEZE_MS = 5000;      // duración de Congelar
const FLASH_MS = 280;        // duración de los destellos
const MAX_PARTICLES = 300;   // tope de partículas vivas

// Catálogo: cada power-up define su nombre, ícono, color de brillo y su efecto.
// `apply(piece)` se ejecuta tras fijar la pieza y devuelve los puntos ganados.
const SPECIALS = {
  bomb:      { name: 'Bomba',    icon: '💣', glow: '#ff7043', apply: effectBomb },
  lightning: { name: 'Rayo',     icon: '⚡', glow: '#fff176', apply: effectLightning },
  tint:      { name: 'Tinte',    icon: '🎨', glow: '#f06292', apply: effectTint },
  gravity:   { name: 'Gravedad', icon: '⬇️', glow: '#b388ff', apply: effectGravity },
  freeze:    { name: 'Congelar', icon: '❄️', glow: '#81d4fa', apply: effectFreeze },
};
const SPECIAL_IDS = Object.keys(SPECIALS);

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const nextCanvas = document.getElementById('next-canvas');
const nextCtx = nextCanvas.getContext('2d');
const scoreEl = document.getElementById('score');
const linesEl = document.getElementById('lines');
const levelEl = document.getElementById('level');
const specialBar = document.getElementById('special-bar');
const specialFill = document.getElementById('special-fill');
const specialText = document.getElementById('special-text');
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlay-title');
const overlayScore = document.getElementById('overlay-score');
const restartBtn = document.getElementById('restart-btn');
const themeToggle = document.getElementById('theme-toggle');

let board, current, next, score, lines, level, paused, gameOver, lastTime, dropAccum, dropInterval, animId;
// Estado de power-ups y efectos visuales
let linesToSpecial, specialPending, freezeLeft, particles, flashes;

function createBoard() {
  return Array.from({ length: ROWS }, () => new Array(COLS).fill(0));
}

function randomPiece() {
  const type = Math.floor(Math.random() * (PIECES.length - 1)) + 1;
  const shape = PIECES[type].map(row => [...row]);
  return { type, shape, x: Math.floor(COLS / 2) - Math.floor(shape[0].length / 2), y: 0, special: null };
}

// Pieza normal con un power-up elegido al azar.
function makeSpecialPiece() {
  const piece = randomPiece();
  piece.special = SPECIAL_IDS[Math.floor(Math.random() * SPECIAL_IDS.length)];
  return piece;
}

function collide(shape, ox, oy) {
  for (let r = 0; r < shape.length; r++) {
    for (let c = 0; c < shape[r].length; c++) {
      if (!shape[r][c]) continue;
      const nx = ox + c;
      const ny = oy + r;
      if (nx < 0 || nx >= COLS || ny >= ROWS) return true;
      if (ny >= 0 && board[ny][nx]) return true;
    }
  }
  return false;
}

function rotateCW(shape) {
  const rows = shape.length, cols = shape[0].length;
  const result = Array.from({ length: cols }, () => new Array(rows).fill(0));
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      result[c][rows - 1 - r] = shape[r][c];
  return result;
}

function tryRotate() {
  const rotated = rotateCW(current.shape);
  const kicks = [0, -1, 1, -2, 2];
  for (const kick of kicks) {
    if (!collide(rotated, current.x + kick, current.y)) {
      current.shape = rotated;
      current.x += kick;
      return;
    }
  }
}

function merge() {
  for (let r = 0; r < current.shape.length; r++)
    for (let c = 0; c < current.shape[r].length; c++)
      if (current.shape[r][c])
        board[current.y + r][current.x + c] = current.shape[r][c];
}

// Puntos por limpiar `n` líneas a la vez. Más de 4 (posible con Gravedad)
// sigue sumando 400 por línea extra en vez de dar 0.
function lineScore(n) {
  return n <= 4 ? LINE_SCORES[n] : LINE_SCORES[4] + (n - 4) * 400;
}

// Contabiliza líneas eliminadas: nivel, velocidad y progreso hacia la
// siguiente pieza especial. Lo usan clearLines() y el Rayo.
function registerLines(n) {
  if (!n) return;
  lines += n;
  level = Math.floor(lines / 10) + 1;
  dropInterval = Math.max(100, 1000 - (level - 1) * 90);
  linesToSpecial -= n;
  if (linesToSpecial <= 0) {
    specialPending = true;
    while (linesToSpecial <= 0) linesToSpecial += SPECIAL_EVERY;
  }
}

function clearLines() {
  let cleared = 0;
  for (let r = ROWS - 1; r >= 0; r--) {
    if (board[r].every(v => v !== 0)) {
      board.splice(r, 1);
      board.unshift(new Array(COLS).fill(0));
      cleared++;
      r++;
    }
  }
  if (cleared) {
    score += lineScore(cleared) * level;
    registerLines(cleared);
    updateHUD();
  }
}

function ghostY() {
  let gy = current.y;
  while (!collide(current.shape, current.x, gy + 1)) gy++;
  return gy;
}

function hardDrop() {
  const gy = ghostY();
  score += (gy - current.y) * 2;
  current.y = gy;
  lockPiece();
}

function softDrop() {
  if (!collide(current.shape, current.x, current.y + 1)) {
    current.y++;
    score += 1;
    updateHUD();
  } else {
    lockPiece();
  }
}

// Pipeline de fijado: merge → efecto especial (si lo hay) → líneas → nueva pieza.
// El efecto modifica el tablero antes de clearLines(), así que las líneas que
// forme (Tinte, Gravedad) se puntúan y cuentan con normalidad.
function lockPiece() {
  const piece = current;
  merge();
  if (piece.special) triggerSpecialEffect(piece);
  clearLines();
  spawn();
}

function spawn() {
  current = next;
  if (specialPending) {
    next = makeSpecialPiece();
    specialPending = false;
  } else {
    next = randomPiece();
  }
  if (collide(current.shape, current.x, current.y)) {
    endGame();
  }
  drawNext();
  updateHUD();
}

// ---- Power-Ups: efectos ----

// Dispara el efecto del power-up de una pieza recién fijada.
function triggerSpecialEffect(piece) {
  const def = SPECIALS[piece.special];
  score += def.apply(piece);
  shake();
  updateHUD();
}

// Celda ocupada de la forma más cercana al centro de su matriz (coordenadas locales).
function shapeCenter(shape) {
  const mid = (shape.length - 1) / 2;
  let best = null, bestD = Infinity;
  for (let r = 0; r < shape.length; r++)
    for (let c = 0; c < shape[r].length; c++) {
      if (!shape[r][c]) continue;
      const d = (r - mid) ** 2 + (c - mid) ** 2;
      if (d < bestD) { bestD = d; best = { r, c }; }
    }
  return best;
}

// "Centro de impacto" de una pieza en coordenadas del tablero.
function pieceCenter(piece) {
  const { r, c } = shapeCenter(piece.shape);
  return { x: piece.x + c, y: piece.y + r };
}

function inBounds(x, y) {
  return x >= 0 && x < COLS && y >= 0 && y < ROWS;
}

// Vacía una celda con partículas de su color. Devuelve true si había bloque.
function destroyCell(x, y) {
  if (!inBounds(x, y) || !board[y][x]) return false;
  spawnParticles((x + 0.5) * BLOCK, (y + 0.5) * BLOCK, COLORS[board[y][x]], 6);
  board[y][x] = 0;
  return true;
}

// Bomba: destruye el área 3×3 alrededor del centro de impacto.
function effectBomb(piece) {
  const center = pieceCenter(piece);
  const area = [];
  let destroyed = 0;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const x = center.x + dx, y = center.y + dy;
      if (!inBounds(x, y)) continue;
      area.push({ x, y });
      if (destroyCell(x, y)) destroyed++;
    }
  addFlash(area, SPECIALS.bomb.glow);
  spawnParticles((center.x + 0.5) * BLOCK, (center.y + 0.5) * BLOCK, '#ffe0b2', 30);
  return destroyed * BLOCK_POINTS * level;
}

// Rayo: limpia la columna y la fila (en cruz) del bloque central de la pieza.
// La fila se elimina como una línea normal (cuenta para nivel y progreso).
function effectLightning(piece) {
  const center = pieceCenter(piece);
  const cross = [];
  let destroyed = 0;
  for (let y = 0; y < ROWS; y++) {
    cross.push({ x: center.x, y });
    if (y !== center.y && destroyCell(center.x, y)) destroyed++;
  }
  for (let x = 0; x < COLS; x++) {
    cross.push({ x, y: center.y });
    if (board[center.y][x])
      spawnParticles((x + 0.5) * BLOCK, (center.y + 0.5) * BLOCK, COLORS[board[center.y][x]], 5);
  }
  board.splice(center.y, 1);
  board.unshift(new Array(COLS).fill(0));

  const points = destroyed * BLOCK_POINTS * level + lineScore(1) * level;
  registerLines(1);
  addFlash(cross, SPECIALS.lightning.glow);
  return points;
}

// Tinte: elige al azar un color presente en el tablero y convierte todos sus
// bloques en comodines que se disuelven (bonus por bloque). Lo que había encima
// de cada comodín baja para ocupar su hueco, lo que suele cerrar filas casi
// completas que clearLines() elimina a continuación.
function effectTint() {
  const present = new Set();
  for (const row of board) for (const v of row) if (v) present.add(v);
  if (!present.size) return 0;
  const colors = [...present];
  const target = colors[Math.floor(Math.random() * colors.length)];

  const marked = [];
  for (let y = 0; y < ROWS; y++)
    for (let x = 0; x < COLS; x++)
      if (board[y][x] === target) {
        marked.push({ x, y });
        spawnParticles((x + 0.5) * BLOCK, (y + 0.5) * BLOCK, null, 6); // arcoíris
      }
  addFlash(marked, '#ffffff');
  collapseCells(marked);
  return marked.length * TINT_POINTS * level;
}

// Elimina las celdas indicadas y, columna por columna, baja solo lo que había
// encima de ellas. El resto de huecos del tablero se mantiene.
function collapseCells(cells) {
  const byCol = new Map();
  for (const { x, y } of cells) {
    if (!byCol.has(x)) byCol.set(x, new Set());
    byCol.get(x).add(y);
  }
  for (const [x, removed] of byCol) {
    const col = [];
    for (let y = 0; y < ROWS; y++) if (!removed.has(y)) col.push(board[y][x]);
    while (col.length < ROWS) col.unshift(0);
    for (let y = 0; y < ROWS; y++) board[y][x] = col[y];
  }
}

// Compacta cada columna: todos los bloques caen hasta no dejar huecos debajo.
// Devuelve las columnas que cambiaron.
function applyGravity() {
  const movedCols = [];
  for (let x = 0; x < COLS; x++) {
    const blocks = [];
    for (let y = 0; y < ROWS; y++) if (board[y][x]) blocks.push(board[y][x]);
    const col = new Array(ROWS - blocks.length).fill(0).concat(blocks);
    let changed = false;
    for (let y = 0; y < ROWS; y++) {
      if (board[y][x] !== col[y]) changed = true;
      board[y][x] = col[y];
    }
    if (changed) movedCols.push(x);
  }
  return movedCols;
}

// Gravedad: compacta el tablero. Las líneas que se formen (combos incluidos)
// las elimina y puntúa clearLines() justo después.
function effectGravity() {
  const movedCols = applyGravity();
  for (const x of movedCols) {
    // polvo en la base de la columna compactada
    let top = 0;
    while (top < ROWS && !board[top][x]) top++;
    spawnParticles((x + 0.5) * BLOCK, top * BLOCK, SPECIALS.gravity.glow, 8);
  }
  const all = [];
  for (const x of movedCols) for (let y = 0; y < ROWS; y++) all.push({ x, y });
  addFlash(all, SPECIALS.gravity.glow);
  return 0;
}

// Congelar: detiene la caída automática FREEZE_MS milisegundos.
function effectFreeze() {
  freezeLeft = FREEZE_MS;
  dropAccum = 0;
  canvas.classList.add('frozen');
  for (let i = 0; i < 12; i++)
    spawnParticles(Math.random() * COLS * BLOCK, Math.random() * ROWS * BLOCK, '#e1f5fe', 3);
  return 0;
}

// ---- Efectos visuales ----

// Lanza `n` partículas desde (x, y) en píxeles. color null = arcoíris.
function spawnParticles(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    if (particles.length >= MAX_PARTICLES) particles.shift();
    const angle = Math.random() * Math.PI * 2;
    const speed = 60 + Math.random() * 240;
    particles.push({
      x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 120,
      life: 0,
      max: 400 + Math.random() * 400,
      size: 2 + Math.random() * 3,
      color: color ?? `hsl(${Math.floor(Math.random() * 360)}, 90%, 65%)`,
    });
  }
}

// Destello que se desvanece sobre una lista de celdas.
function addFlash(cells, color) {
  flashes.push({ cells, color, life: 0, max: FLASH_MS });
}

// Avanza partículas y destellos. dt se acota para que una pestaña en segundo
// plano no dispare las partículas fuera del tablero.
function updateEffects(dt) {
  const step = Math.min(Math.max(dt, 0), 100);
  const s = step / 1000;
  for (const p of particles) {
    p.life += step;
    p.vy += 900 * s;
    p.x += p.vx * s;
    p.y += p.vy * s;
  }
  particles = particles.filter(p => p.life < p.max);
  for (const f of flashes) f.life += step;
  flashes = flashes.filter(f => f.life < f.max);
}

function drawEffects() {
  for (const f of flashes) {
    ctx.globalAlpha = 0.7 * (1 - f.life / f.max);
    ctx.fillStyle = f.color;
    for (const { x, y } of f.cells) ctx.fillRect(x * BLOCK, y * BLOCK, BLOCK, BLOCK);
  }
  for (const p of particles) {
    ctx.globalAlpha = 1 - p.life / p.max;
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
  }
  ctx.globalAlpha = 1;
}

// Sacudida del tablero (animación CSS). El reflow reinicia la animación.
function shake() {
  canvas.classList.remove('shake');
  void canvas.offsetWidth;
  canvas.classList.add('shake');
}

// Tinte azul y temporizador mientras Congelar está activo.
function drawFreezeOverlay() {
  ctx.fillStyle = 'rgba(129, 212, 250, 0.08)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = 'bold 18px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const text = `❄ ${(freezeLeft / 1000).toFixed(1)}s`;
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0, 40, 70, 0.6)';
  ctx.strokeText(text, canvas.width / 2, 8);
  ctx.fillStyle = '#b3e5fc';
  ctx.fillText(text, canvas.width / 2, 8);
}

// Indicador de pieza especial: borde brillante (pulsante si `pulse`) en cada
// bloque e ícono del power-up en el bloque central. (ox, oy) = origen en celdas.
function drawSpecialMarks(context, piece, ox, oy, size, pulse, alpha = 1) {
  const def = SPECIALS[piece.special];
  const shape = piece.shape;
  const glow = pulse ? 0.55 + 0.45 * Math.sin(performance.now() / 120) : 1;
  context.save();
  context.globalAlpha = glow * alpha;
  context.strokeStyle = def.glow;
  context.lineWidth = 2;
  context.shadowColor = def.glow;
  context.shadowBlur = pulse ? 12 : 6;
  for (let r = 0; r < shape.length; r++)
    for (let c = 0; c < shape[r].length; c++)
      if (shape[r][c])
        context.strokeRect((ox + c) * size + 2, (oy + r) * size + 2, size - 4, size - 4);
  context.shadowBlur = 0;
  context.globalAlpha = alpha;
  const { r, c } = shapeCenter(shape);
  context.font = `${Math.floor(size * 0.65)}px system-ui, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(def.icon, (ox + c + 0.5) * size, (oy + r + 0.5) * size + 1);
  context.restore();
}

// ---- HUD y render ----

function updateHUD() {
  scoreEl.textContent = score.toLocaleString();
  linesEl.textContent = lines;
  levelEl.textContent = level;

  const ready = specialPending || (next && next.special);
  const done = SPECIAL_EVERY - linesToSpecial;
  specialFill.style.width = `${ready ? 100 : (done / SPECIAL_EVERY) * 100}%`;
  specialBar.classList.toggle('ready', !!ready);
  specialBar.setAttribute('aria-valuenow', ready ? SPECIAL_EVERY : done);
  if (next && next.special) {
    const def = SPECIALS[next.special];
    specialText.textContent = `¡Siguiente: ${def.icon} ${def.name}!`;
  } else if (current && current.special) {
    const def = SPECIALS[current.special];
    specialText.textContent = `En juego: ${def.icon} ${def.name}`;
  } else {
    specialText.textContent = linesToSpecial === 1
      ? 'Falta 1 línea'
      : `Faltan ${linesToSpecial} líneas`;
  }
}

function drawBlock(context, x, y, colorIndex, size, alpha) {
  if (!colorIndex) return;
  const color = COLORS[colorIndex];
  context.globalAlpha = alpha ?? 1;
  context.fillStyle = color;
  context.fillRect(x * size + 1, y * size + 1, size - 2, size - 2);
  // highlight
  context.fillStyle = 'rgba(255,255,255,0.12)';
  context.fillRect(x * size + 1, y * size + 1, size - 2, 4);
  context.globalAlpha = 1;
}

function drawGrid() {
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--grid').trim();
  ctx.lineWidth = 0.5;
  for (let c = 1; c < COLS; c++) {
    ctx.beginPath();
    ctx.moveTo(c * BLOCK, 0);
    ctx.lineTo(c * BLOCK, ROWS * BLOCK);
    ctx.stroke();
  }
  for (let r = 1; r < ROWS; r++) {
    ctx.beginPath();
    ctx.moveTo(0, r * BLOCK);
    ctx.lineTo(COLS * BLOCK, r * BLOCK);
    ctx.stroke();
  }
}

function draw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawGrid();

  // board
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++)
      drawBlock(ctx, c, r, board[r][c], BLOCK);

  // ghost
  const gy = ghostY();
  for (let r = 0; r < current.shape.length; r++)
    for (let c = 0; c < current.shape[r].length; c++)
      if (current.shape[r][c])
        drawBlock(ctx, current.x + c, gy + r, current.shape[r][c], BLOCK, 0.2);
  if (current.special) drawSpecialMarks(ctx, current, current.x, gy, BLOCK, false, 0.35);

  // current piece
  for (let r = 0; r < current.shape.length; r++)
    for (let c = 0; c < current.shape[r].length; c++)
      drawBlock(ctx, current.x + c, current.y + r, current.shape[r][c], BLOCK);
  if (current.special) drawSpecialMarks(ctx, current, current.x, current.y, BLOCK, true);

  drawEffects();
  if (freezeLeft > 0) drawFreezeOverlay();
}

function drawNext() {
  const NB = 30;
  nextCtx.clearRect(0, 0, nextCanvas.width, nextCanvas.height);
  const shape = next.shape;
  const offX = Math.floor((4 - shape[0].length) / 2);
  const offY = Math.floor((4 - shape.length) / 2);
  for (let r = 0; r < shape.length; r++)
    for (let c = 0; c < shape[r].length; c++)
      drawBlock(nextCtx, offX + c, offY + r, shape[r][c], NB);
  if (next.special) drawSpecialMarks(nextCtx, next, offX, offY, NB, false);
}

function endGame() {
  gameOver = true;
  cancelAnimationFrame(animId);
  overlayTitle.textContent = 'GAME OVER';
  overlayScore.textContent = `Puntuación: ${score.toLocaleString()}`;
  overlay.classList.remove('hidden');
}

function togglePause() {
  if (gameOver) return;
  paused = !paused;
  if (!paused) {
    lastTime = performance.now();
    loop(lastTime);
  } else {
    cancelAnimationFrame(animId);
    overlayTitle.textContent = 'PAUSA';
    overlayScore.textContent = '';
    overlay.classList.remove('hidden');
  }
}

function loop(ts) {
  if (gameOver || paused) return;
  const dt = ts - lastTime;
  lastTime = ts;
  updateEffects(dt);
  if (freezeLeft > 0) {
    // Congelar: no hay caída automática. El tiempo avanza con dt, así que
    // la pausa también detiene el temporizador.
    freezeLeft = Math.max(0, freezeLeft - Math.max(dt, 0));
    if (freezeLeft === 0) canvas.classList.remove('frozen');
  } else {
    dropAccum += dt;
    if (dropAccum >= dropInterval) {
      dropAccum = 0;
      if (!collide(current.shape, current.x, current.y + 1)) {
        current.y++;
      } else {
        lockPiece();
      }
    }
  }
  draw();
  // endGame() pudo llamarse en este frame: su cancelAnimationFrame no detiene
  // el frame en curso, así que no hay que re-programar el bucle.
  if (gameOver) return;
  animId = requestAnimationFrame(loop);
}

function init() {
  board = createBoard();
  score = 0;
  lines = 0;
  level = 1;
  paused = false;
  gameOver = false;
  dropInterval = 1000;
  dropAccum = 0;
  linesToSpecial = SPECIAL_EVERY;
  specialPending = false;
  freezeLeft = 0;
  particles = [];
  flashes = [];
  canvas.classList.remove('frozen', 'shake');
  lastTime = performance.now();
  current = null;
  next = randomPiece();
  spawn();
  updateHUD();
  overlay.classList.add('hidden');
  cancelAnimationFrame(animId);
  animId = requestAnimationFrame(loop);
}

document.addEventListener('keydown', e => {
  if (e.code === 'KeyP') { togglePause(); return; }
  if (paused || gameOver) return;
  switch (e.code) {
    case 'ArrowLeft':
      if (!collide(current.shape, current.x - 1, current.y)) current.x--;
      break;
    case 'ArrowRight':
      if (!collide(current.shape, current.x + 1, current.y)) current.x++;
      break;
    case 'ArrowDown':
      softDrop();
      break;
    case 'ArrowUp':
    case 'KeyX':
      tryRotate();
      break;
    case 'Space':
      e.preventDefault();
      hardDrop();
      break;
  }
  updateHUD();
});

restartBtn.addEventListener('click', init);

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const toLight = theme === 'dark';
  themeToggle.textContent = toLight ? '☀️ Claro' : '🌙 Oscuro';
  themeToggle.setAttribute('aria-label', toLight ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro');
  // El bucle está detenido en pausa y game over: repintar a mano
  if (current) { draw(); drawNext(); }
}

themeToggle.addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  try { localStorage.setItem('theme', theme); } catch (e) {}
  applyTheme(theme);
  themeToggle.blur(); // evita que Space/Enter lo reactiven durante el juego
});

applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
init();
