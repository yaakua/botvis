const searchInputs = document.querySelectorAll<HTMLInputElement>("[data-docs-search]");

function filterScope(input: HTMLInputElement): void {
  const query = input.value.trim().toLowerCase();
  const scope = input.closest<HTMLElement>("[data-docs-search-scope]") ?? document.body;
  const items = scope.querySelectorAll<HTMLElement>("[data-doc-item]");
  let visibleCount = 0;

  for (const item of items) {
    const haystack = (item.dataset.docSearch ?? "").toLowerCase();
    const matched = query.length === 0 || haystack.includes(query);
    item.hidden = !matched;
    if (matched) visibleCount += 1;
  }

  const groups = scope.querySelectorAll<HTMLElement>("[data-doc-group]");
  for (const group of groups) {
    const hasVisible = group.querySelector("[data-doc-item]:not([hidden])") !== null;
    group.hidden = !hasVisible;
  }

  const emptyEl = scope.querySelector<HTMLElement>("[data-docs-search-empty]");
  if (emptyEl) {
    emptyEl.hidden = visibleCount > 0;
  }
}

for (const input of searchInputs) {
  input.addEventListener("input", () => filterScope(input));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      input.value = "";
      filterScope(input);
      input.blur();
    }
  });
}

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement | null;
  const isTyping =
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.isContentEditable);
  if (isTyping) return;

  if (event.key === "/" || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")) {
    const primaryInput = document.querySelector<HTMLInputElement>("[data-docs-search]");
    if (primaryInput) {
      event.preventDefault();
      primaryInput.focus();
      primaryInput.select();
    }
  }
});

const toggleBtn = document.querySelector<HTMLButtonElement>("[data-docs-sidebar-toggle]");
const sidebar = document.querySelector<HTMLElement>("[data-docs-sidebar]");
if (toggleBtn && sidebar) {
  toggleBtn.addEventListener("click", () => {
    const expanded = toggleBtn.getAttribute("aria-expanded") === "true";
    toggleBtn.setAttribute("aria-expanded", String(!expanded));
    sidebar.classList.toggle("is-open", !expanded);
  });
}
