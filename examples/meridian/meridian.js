const bearing = document.querySelector("#bearing");
const rotor = document.querySelector("#rotor");
const accent = document.querySelector("#accent");
const output = document.querySelector("output");
const narrow = matchMedia("(max-width: 600px)");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

const scale = document.querySelector("#scale");
for (let degree = -35; degree <= 35; degree++) {
  const tick = document.createElementNS(scale.namespaceURI, "path");
  tick.setAttribute("transform", `rotate(${degree} 400 360)`);
  tick.setAttribute("d", `M400 97V${degree % 5 === 0 ? 82 : 90}`);
  scale.append(tick);
  if (degree % 10 === 0) {
    const mark = document.createElementNS(scale.namespaceURI, "text");
    mark.setAttribute("transform", `rotate(${degree} 400 360) translate(400 78)`);
    mark.setAttribute("stroke", "none");
    mark.textContent = Math.abs(degree);
    scale.append(mark);
  }
}

function render(progress) {
  bearing.valueAsNumber = progress;
  const angle = (progress - 50) * 7 / 10;
  const position = progress < 50 ? "Left" : progress > 50 ? "Right" : "Center";
  const mix = (narrow.matches ? 100 - progress : progress) / 100;
  const rgb = [255 - 223 * mix, 66 + 166 * mix, 56 + 199 * mix];
  rotor.setAttribute("transform", `rotate(${angle} 400 360)`);
  accent.setAttribute("fill", `rgb(${rgb.join(", ")})`);
  output.value = `${position} ${angle > 0 ? "+" : ""}${angle}°`;
  bearing.setAttribute("aria-valuetext", output.value);
}

let frame;
function stop() {
  cancelAnimationFrame(frame);
}

function travel(target) {
  stop();
  const start = bearing.valueAsNumber;
  if (reduced.matches || start === target) {
    render(target);
    return;
  }
  const began = performance.now();
  const duration = Math.abs(target - start) * 10;
  function advance(now) {
    const elapsed = Math.min(1, Math.max(0, now - began) / duration);
    const fraction = (1 - Math.cos(Math.PI * elapsed)) / 2;
    render(Math.round(start + (target - start) * fraction));
    if (elapsed < 1 && !reduced.matches) frame = requestAnimationFrame(advance);
    else render(target);
  }
  frame = requestAnimationFrame(advance);
}

document.querySelector("#left").addEventListener("click", () => travel(0));
document.querySelector("#right").addEventListener("click", () => travel(100));
bearing.addEventListener("pointerdown", stop);
bearing.addEventListener("input", () => {
  stop();
  render(bearing.valueAsNumber);
});
narrow.addEventListener("change", () => render(bearing.valueAsNumber));
render(bearing.valueAsNumber);
