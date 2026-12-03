// The command bar replaces the 27-button toolbar: one place to ask or do anything (Cmd/Ctrl+K or "/").
// Suggestions depend on the current mode; anything typed that is not a local command goes to the Commander.
export class CommandBar {
  constructor(root, { onRun, suggestions }) {
    this.root = root; this.onRun = onRun; this.suggestions = suggestions; this.sel = 0; this.items = [];
    root.innerHTML = '<div class="box" role="dialog" aria-label="Command bar"><input id="cmd-in" autocomplete="off" spellcheck="false" placeholder="Ask or command — e.g. M7.2 earthquake + high tide"><ul role="listbox"></ul></div>';
    this.input = root.querySelector('input'); this.list = root.querySelector('ul');
    this.input.addEventListener('input', () => { this.sel = 0; this.render(); });
    this.input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = this.items.length; if (n) { this.sel = (this.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; this.render(); } }
      else if (e.key === 'Enter') { e.preventDefault(); const it = this.items[this.sel], typed = this.input.value.trim(); this.run(typed && (!it || !it.cmd.toLowerCase().startsWith(typed.toLowerCase())) ? typed : it ? it.cmd : typed); }
      else if (e.key === 'Escape') this.close();
    });
    this.list.addEventListener('click', e => { const li = e.target.closest('li'); if (li) this.run(this.items[+li.dataset.i].cmd); });
    root.addEventListener('mousedown', e => { if (e.target === root) this.close(); });
    addEventListener('keydown', e => {
      const typing = /INPUT|TEXTAREA/.test(document.activeElement && document.activeElement.tagName);
      if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.toggle(); }
      else if (e.key === '/' && !typing) { e.preventDefault(); this.open(); }
    });
  }
  get isOpen() { return this.root.classList.contains('open'); }
  open(text = '') { this.root.classList.add('open'); this.input.value = text; this.sel = 0; this.render(); this.input.focus(); }
  close() { this.root.classList.remove('open'); this.input.blur(); }
  toggle() { this.isOpen ? this.close() : this.open(); }
  run(text) { if (!text) return; this.close(); this.onRun(text); }
  render() {
    const q = this.input.value.trim().toLowerCase(), all = this.suggestions();
    this.items = (q ? all.filter(s => (s.cmd + ' ' + s.hint).toLowerCase().includes(q)) : all).slice(0, 9);
    this.list.innerHTML = this.items.map((s, i) => `<li role="option" data-i="${i}" aria-selected="${i === this.sel}"><span>${esc(s.cmd)}</span><small>${esc(s.hint)}</small></li>`).join('')
      || `<li aria-selected="true"><span>Ask the Commander: “${esc(this.input.value)}”</span><small>Enter</small></li>`;
  }
}
export const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
