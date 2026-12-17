// Toolbar of the free-font-site window.
const $ = (id) => document.getElementById(id);
let current = null;
$('back').onclick = () => window.sites.nav('back');
$('fwd').onclick = () => window.sites.nav('forward');
$('reload').onclick = () => window.sites.nav('reload');
$('folder').onclick = () => window.sites.nav('folder');
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter' && current) window.sites.nav('site', { id: current, query: $('q').value }); });
window.sites.onState((m) => {
  if (m.sites) {
    $('sites').innerHTML = '';
    for (const s of m.sites) {
      const b = document.createElement('button');
      b.textContent = s.name; b.dataset.id = s.id;
      b.onclick = () => { current = s.id; mark(); window.sites.nav('site', { id: s.id, query: $('q').value }); };
      $('sites').appendChild(b);
    }
  }
  if (m.site) { current = m.site; mark(); }
  if (m.query != null) $('q').value = m.query;
  if (m.url != null) $('url').textContent = m.url;
  if (m.back != null) $('back').disabled = !m.back;
  if (m.forward != null) $('fwd').disabled = !m.forward;
  if (m.message) $('msg').textContent = m.message;
});
function mark() { document.querySelectorAll('#sites button').forEach((b) => b.classList.toggle('on', b.dataset.id === current)); }
