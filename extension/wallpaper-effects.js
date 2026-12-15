const FRAME_INTERVAL = 1000 / 24;
const CHARACTERS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ()[]{}<>+-=/*:.";
const FISH = [
  [" ><(((o>"],
  ["   .--.  ", "><(    o>", "   `--'  "],
  ["     /\\  ", " ><=(  o>", "     \\/  "],
  ["    _.-._  ", "><((     o>", "    `-._.' "],
];
const REFLECTED = { "<": ">", ">": "<", "(": ")", ")": "(", "/": "\\", "\\": "/" };
const BUBBLES = [".", "o", "O"];

function reflect(lines) {
  return lines.map(line => Array.from(line).reverse().map(char => REFLECTED[char] ?? char).join(""));
}

function matrixScene(ctx, width, height) {
  const spacing = Math.max(18, Math.ceil(width / 100));
  const rows = Math.ceil(height / spacing);
  const streams = Array.from({ length: Math.ceil(width / spacing) }, (_, column) => ({
    x: column * spacing + 2,
    head: Math.random() * (rows + 14),
    speed: 5 + Math.random() * 13,
    length: 8 + Math.floor(Math.random() * 15),
    seed: Math.floor(Math.random() * CHARACTERS.length),
  }));

  return time => {
    ctx.font = `${spacing - 3}px monospace`;
    for (const stream of streams) {
      const head = Math.floor((stream.head + time * stream.speed) % (rows + stream.length + 4));
      for (let index = 0; index < stream.length; index += 1) {
        const row = head - index;
        if (row < 0 || row >= rows) continue;
        const flicker = Math.floor(time * (index < 2 ? 12 : 2));
        const char = (stream.seed + row * 17 + flicker * 7) % CHARACTERS.length;
        ctx.globalAlpha = index === 0 ? .63 : .32 * (1 - index / stream.length) ** 1.35;
        ctx.fillText(CHARACTERS[char], stream.x, row * spacing);
      }
    }
  };
}

function aquariumScene(ctx, width, height) {
  const fontSize = width < 600 ? 14 : 17;
  const font = `${fontSize}px monospace`;
  ctx.font = font;
  const cell = ctx.measureText("M").width;
  const count = Math.min(14, Math.max(4, Math.round(width * height / 105_000)));
  const fish = Array.from({ length: count }, (_, index) => {
    const right = index % 2 === 0;
    const sprite = FISH[index % FISH.length];
    const span = Math.max(...sprite.map(line => line.length)) * cell;
    return {
      right, span, lines: right ? sprite : reflect(sprite),
      phase: Math.random() * (width + 2 * span),
      y: height * (.12 + .66 * Math.random()),
      speed: 18 + 28 * Math.random(),
      opacity: .28 + .24 * Math.random(),
    };
  });
  const bubbles = Array.from({ length: count * 2 }, (_, index) => ({
    x: Math.random() * width,
    y: Math.random() * height,
    speed: 11 + 18 * Math.random(),
    glyph: BUBBLES[index % BUBBLES.length],
  }));
  const plants = Array.from({ length: Math.ceil(width / 135) }, (_, index) => ({
    x: index * 135 + 25 + Math.random() * 55,
    height: 2 + Math.floor(Math.random() * 4),
  }));

  return time => {
    ctx.font = font;
    ctx.globalAlpha = .23;
    for (const bubble of bubbles) {
      const y = height - (bubble.y + time * bubble.speed) % height;
      const x = bubble.x + Math.sin(time + bubble.y) * cell;
      ctx.fillText(bubble.glyph, x, y);
    }
    ctx.globalAlpha = .35;
    for (const plant of plants) {
      for (let row = 0; row < plant.height; row += 1) {
        const bend = Math.sin(time * 1.5 + row * .66 + plant.x);
        const x = plant.x + bend * row * cell / 3;
        const glyph = bend > .45 ? "/" : bend < -.45 ? "\\" : "|";
        ctx.fillText(glyph, x, height - fontSize * (row + 1.7));
      }
    }
    ctx.globalAlpha = .22;
    for (let x = 4; x < width; x += cell * 13) ctx.fillText(".,_     .", x, height - fontSize);
    for (const item of fish) {
      const travel = (item.phase + time * item.speed) % (width + 2 * item.span);
      const x = item.right ? travel - item.span : width - travel;
      const y = item.y + Math.sin(time * 1.18 + item.phase) * fontSize / 2;
      ctx.globalAlpha = item.opacity;
      item.lines.forEach((line, index) => ctx.fillText(line, x, y + index * fontSize));
    }
  };
}

export function createWallpaperAnimation(canvas, kind, initialAccent) {
  const ctx = canvas.getContext("2d");
  const createScene = kind === "matrix" ? matrixScene : aquariumScene;
  let accent = initialAccent;
  let width, height, scene;
  let time = 0;
  let previous;
  let nextFrame = 0;
  let request = null;

  function draw() {
    if (!scene) return;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = accent;
    scene(time);
  }

  const resize = new ResizeObserver(([entry]) => {
    ({ width, height } = entry.contentRect);
    if (!width || !height) return;
    const scale = Math.min(devicePixelRatio, 1.5, Math.sqrt(2_500_000 / (width * height)));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    ctx.textBaseline = "top";
    scene = createScene(ctx, width, height);
    draw();
  });
  resize.observe(canvas);

  function frame(timestamp) {
    if (timestamp >= nextFrame) {
      if (previous !== undefined) time += Math.min(100, timestamp - previous) / 1000;
      previous = timestamp;
      nextFrame = timestamp - nextFrame > FRAME_INTERVAL ? timestamp + FRAME_INTERVAL : nextFrame + FRAME_INTERVAL;
      draw();
    }
    request = requestAnimationFrame(frame);
  }

  function setPlaying(playing) {
    if (playing && request === null) {
      previous = undefined;
      nextFrame = 0;
      request = requestAnimationFrame(frame);
    } else if (!playing && request !== null) {
      cancelAnimationFrame(request);
      request = null;
    }
  }

  return {
    setPlaying,
    setAccent(color) {
      if (accent === color) return;
      accent = color;
      draw();
    },
    destroy() {
      setPlaying(false);
      resize.disconnect();
    },
  };
}
