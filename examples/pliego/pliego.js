const publications = {
  marea: {
    title: "Marea",
    master: "marea.svg",
    cover: "Un pez de plata salta entre las olas frente al sol rojo.",
    masthead: "La cola de la M se curva como una ola bajo las letras de Marea.",
    illustration: "Las escamas del pez repiten los arcos de espuma que cruzan el agua.",
  },
  surco: {
    title: "Surco",
    master: "surco.svg",
    cover: "Una amapola roja se abre sobre los surcos del campo.",
    masthead: "Las letras altas de Surco dejan apenas una rendija de papel entre los trazos.",
    illustration: "Las líneas de los pétalos convergen en el centro negro de la amapola.",
  },
};
const partNames = { masthead: "Cabecera", illustration: "Ilustración" };

const catalog = document.querySelector("main");
const issues = document.querySelectorAll("[data-issue]");
const parts = document.querySelector(".parts");
const back = document.querySelector("#back");
const master = document.querySelector("#master");
const overview = document.querySelector("#overview");
const stage = document.querySelector("figure");
const light = document.querySelector("#light");
const reduce = document.querySelector("input");
const preference = matchMedia("(prefers-reduced-motion: reduce)");

function show(publication, view) {
  const issue = publications[publication];
  const cover = view === "cover";
  catalog.dataset.publication = publication;
  catalog.dataset.view = view;
  for (const button of issues) {
    button.setAttribute("aria-pressed", button.dataset.issue === publication);
  }
  parts.hidden = !cover;
  back.hidden = cover;
  overview.hidden = cover;
  const title = cover ? issue.title : partNames[view];
  document.querySelector("h2").textContent = title;
  document.querySelector("#caption").textContent = issue[view];
  master.alt = cover ? `Portada de ${issue.title}` : `${title} de ${issue.title}`;
  master.src = issue.master;
  overview.src = issue.master;
  document.querySelector("a").href = issue.master;
}

for (const button of issues) {
  button.onclick = () => show(button.dataset.issue, "cover");
}
for (const button of parts.querySelectorAll("button")) {
  button.onclick = () => {
    show(catalog.dataset.publication, button.dataset.part);
    back.focus({ preventScroll: true });
  };
}
back.onclick = () => {
  const origin = parts.querySelector(`[data-part="${catalog.dataset.view}"]`);
  show(catalog.dataset.publication, "cover");
  origin.focus({ preventScroll: true });
};
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !back.hidden) back.click();
});

function illuminate(event) {
  if (reduce.checked || preference.matches) return;
  const rect = stage.getBoundingClientRect();
  light.style.left = `${event.clientX - rect.left}px`;
  light.style.top = `${event.clientY - rect.top}px`;
  light.classList.add("tracking");
}

function release() {
  light.classList.remove("tracking");
  light.style.removeProperty("left");
  light.style.removeProperty("top");
}

stage.onpointermove = event => {
  if (!event.buttons) illuminate(event);
};
stage.onpointerdown = event => {
  stage.setPointerCapture(event.pointerId);
  illuminate(event);
};
stage.onpointerleave = stage.onpointerup = stage.onpointercancel = release;
reduce.onchange = () => {
  catalog.classList.toggle("reduced", reduce.checked);
  release();
};
function syncMotion() {
  reduce.checked = reduce.disabled = preference.matches;
  reduce.onchange();
}
preference.addEventListener("change", syncMotion);
syncMotion();
show("marea", "cover");
