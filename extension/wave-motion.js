const FRAME_INTERVAL = 1000 / 20;

export function createWaveMotion(draw) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const scenes = new Map();
  const visible = new Set();
  let request = null;
  let lastFrame;

  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const scene = scenes.get(target);
      if (!scene) continue;
      if (isIntersecting) visible.add(scene);
      else visible.delete(scene);
    }
    updatePlayback();
  });

  function frame(timestamp) {
    if (lastFrame === undefined || timestamp - lastFrame >= FRAME_INTERVAL - 3) {
      const elapsed = lastFrame === undefined ? 0 : Math.min(timestamp - lastFrame, 100) / 1000;
      lastFrame = timestamp;
      for (const scene of visible) {
        scene.seconds += elapsed;
        draw(scene.context, scene.wave, scene.seconds);
        if (!scene.layer.hasAttribute("data-ready")) scene.layer.setAttribute("data-ready", "");
      }
    }
    request = requestAnimationFrame(frame);
  }

  function updatePlayback() {
    const playing = visible.size > 0 && !document.hidden && !reduced.matches;
    if (playing && request === null) {
      lastFrame = undefined;
      request = requestAnimationFrame(frame);
    } else if (!playing && request !== null) {
      cancelAnimationFrame(request);
      request = null;
    }
  }

  document.addEventListener("visibilitychange", updatePlayback);
  reduced.addEventListener("change", updatePlayback);

  return {
    set(face, wave) {
      const scene = scenes.get(face);
      if (!wave) {
        if (!scene) return;
        scenes.delete(face);
        visible.delete(scene);
        observer.unobserve(face);
        scene.layer.remove();
        updatePlayback();
      } else if (!scene) {
        const layer = document.createElement("span");
        layer.className = "shortcut-wave-view";
        layer.setAttribute("aria-hidden", "true");
        const canvas = document.createElement("canvas");
        canvas.width = wave.width;
        canvas.height = wave.height;
        layer.append(canvas);
        face.prepend(layer);
        scenes.set(face, { layer, context: canvas.getContext("2d"), wave, seconds: 0 });
        observer.observe(face);
      } else if (scene.wave.key !== wave.key) {
        if (scene.wave.phase !== wave.phase) scene.seconds = 0;
        scene.wave = wave;
        scene.layer.removeAttribute("data-ready");
      }
    },
    clear() {
      for (const { layer } of scenes.values()) layer.remove();
      scenes.clear();
      visible.clear();
      observer.disconnect();
      updatePlayback();
    },
  };
}
