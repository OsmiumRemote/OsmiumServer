for (const button of document.querySelectorAll(".copy-btn")) {
  button.addEventListener("click", async () => {
    const code = button.closest(".code-block")?.querySelector("pre code");
    if (!code) return;
    const original = button.textContent;
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = OsmiumUI.text('deploy1');
    } catch {
      button.textContent = OsmiumUI.text('deploy2');
    }
    setTimeout(() => { button.textContent = original; }, 1600);
  });
}
