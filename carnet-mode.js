'use strict';
// Application ouverte depuis Mon Carnet de bord EPS : la classe et l'appel viennent du carnet,
// les observations repartent dans la fiche de chaque élève. Ouverte seule, rien ne change.
// Les classes enregistrées dans cette application ne sont ni lues ni modifiées dans ce mode.
(() => {
  if (!window.Carnet?.embedded) return;
  const CLASS_ID = 'id_carnet';
  const LEVELS = ['Non acquis', 'En cours', 'Acquis', 'Très bien'];
  const appId = id => 'id_' + id.replace(/[^a-zA-Z0-9]/g, '');
  let link = null;        // identifiant de l'application → identifiant du carnet
  let sent = [];          // élèves ayant déjà un bilan pour cette séance
  let last = new Map();   // dernier bilan envoyé, pour n'envoyer que ce qui change
  let stateTimer = null;
  let failed = false;

  const status = (text, error = false) => {
    const el = $('saved');
    el.textContent = text;
    el.classList.toggle('carnet-error', error);
  };
  const waiting = text => { $('content').innerHTML = `<section class="card empty"><h2>Mon carnet EPS</h2><p>${esc(text)}</p></section>`; };

  // ---------- Bilan d'un élève ----------
  function reading(k, values) {
    if (k.type === 'counter') return String(values.reduce((sum, v) => sum + v, 0));
    const labels = k.type === 'binary' ? ['Non réussi', 'Réussi'] : LEVELS;
    if (values.length === 1) return labels[values[0]];
    return labels.map((label, i) => [label, values.filter(v => v === i).length]).filter(([, n]) => n)
      .map(([label, n]) => `${label} ×${n}`).join(', ');
  }
  function report(s, id) {
    const t = s.teams.find(x => x.members.includes(id));
    const played = t ? s.matches.filter(m => [m.a, m.b].includes(t.id) && m.scoreA !== null && m.scoreB !== null) : [];
    const badges = [], details = [];
    let own = 0;
    for (const k of s.criteria) {
      const subject = k.scope === 'team' ? t?.id : id;
      const values = subject ? C.valuesFor(s, subject, k.id) : [];
      if (!values.length) continue;
      own++;
      const text = reading(k, values), line = `${k.label} : ${text}`;
      if (k.scope === 'individual' && line.length <= 40 && badges.length < 6) badges.push(line);
      else details.push({group: k.scope === 'team' ? 'Équipe' : '', label: k.label, value: text});
    }
    const count = {V: 0, N: 0, D: 0};
    for (const m of played) {
      const home = m.a === t.id, us = home ? m.scoreA : m.scoreB, them = home ? m.scoreB : m.scoreA;
      count[us > them ? 'V' : us < them ? 'D' : 'N']++;
      details.push({group: 'Match', label: 'contre ' + (s.teams.find(x => x.id === (home ? m.b : m.a))?.name || 'adversaire'), value: `${us} – ${them}`});
    }
    for (const x of [s, ...s.matches]) {
      for (const [subject, group] of [[id, 'Remarque'], [t?.id, 'Remarque équipe']]) {
        const note = subject && x.notes?.[subject]?.trim();
        if (note) { own++; details.push({group, label: 'Détail', value: note}); }
      }
    }
    if (!own && !played.length) return null;
    const result = played.length ? [`${count.V} V`, count.N ? `${count.N} N` : '', `${count.D} D`].filter(Boolean).join(' / ') : '';
    return {summary: [t ? t.name : 'Sans équipe', result].filter(Boolean).join(' · '), badges, details: details.slice(0, 40)};
  }

  function sendResults() {
    const s = session();
    if (!s) return;
    for (const [id, carnetId] of link) {
      if (s.absent.includes(id)) continue;
      // Tout effacer dans l'application ne laisse pas un ancien bilan dans la fiche.
      const next = report(s, id) || (sent.includes(id) ? {summary: 'Aucune observation retenue', badges: [], details: []} : null);
      if (!next) continue;
      const text = JSON.stringify(next);
      if (last.get(id) === text) continue;
      last.set(id, text);
      if (!sent.includes(id)) sent.push(id);
      Carnet.result(carnetId, next.summary, {badges: next.badges, details: next.details});
    }
  }

  // ---------- Enregistrement ----------
  function pushState() {
    clearTimeout(stateTimer);
    stateTimer = null;
    return Carnet.storage.set({version: 1, db, sent: {date: session()?.date, ids: sent}}).then(() => {
      failed = false;
      status('✓ Enregistré dans le carnet');
    }, error => {
      failed = true;
      status('Non enregistré dans le carnet · ' + error.message, true);
      throw error;
    });
  }
  // Remplace l'enregistrement local : le carnet garde l'état du cycle.
  const saveToCarnet = () => {
    if (!link) return false;
    if (session()?.sport) Carnet.session('seance', session().sport === 'Activité à choisir' ? 'Sports collectifs' : session().sport.slice(0, 80));
    sendResults();
    clearTimeout(stateTimer);
    stateTimer = setTimeout(() => pushState().catch(() => {}), 400);
    return true;
  };
  Carnet.onClose(() => !link ? undefined : stateTimer || failed ? pushState() : undefined);
  Carnet.onStatus(state => { if (state.error) { last.clear(); failed = true; status(state.text + ' · ' + state.error.message, true); } });

  // ---------- Ce qui appartient au carnet n'est pas modifiable ici ----------
  const fromCarnet = () => notify('La classe, l’appel et la date viennent du carnet. Modifie-les dans l’appel, puis rouvre l’application.');
  const blocked = ['class-dialog', 'delete-class', 'repair-roster', 'presence', 'new-session', 'delete-session', 'settings', 'import', 'student-gateway', 'peer-entry', 'student-session', 'fullscreen'];
  // Rien n'est changé tant que le carnet n'a pas répondu : affichée dans un autre site, l'application reste autonome.
  function activate() {
    document.body.classList.add('carnet-embedded');
    for (const name of blocked) actions[name] = fromCarnet;
    actions.landing = actions['teacher-entry'] = () => { view = 'home'; render(); };
    save = saveToCarnet;
  }

  // ---------- Ouverture ----------
  function open(classe) {
    let saved = null;
    try { if (classe.state?.version === 1) saved = C.validate(classe.state.db); }
    catch { throw Error('Le travail gardé dans le carnet est illisible. Il n’a pas été modifié. Reviens au carnet et choisis « Nouveau cycle ».'); }
    activate();
    db = saved || C.empty();
    let group = db.classes.find(c => c.id === CLASS_ID);
    if (!group) { group = {id: CLASS_ID, name: '', students: []}; db.classes = [group]; }
    group.name = classe.class.name;
    link = new Map(classe.students.map(p => [appId(p.id), p.id]));
    globalThis.carnetStatus = {};
    for (const p of classe.students) {
      const id = appId(p.id), known = group.students.find(x => x.id === id);
      if (known) known.name = p.name; else group.students.push({id, name: p.name});
      if (!p.active) carnetStatus[id] = p.status;
    }
    // Un élève parti garde ses anciennes observations, mais n'est plus proposé.
    for (const p of group.students) if (!link.has(p.id)) carnetStatus[p.id] = 'Plus dans la classe';
    db.selectedClass = CLASS_ID;
    let s = db.sessions.find(x => x.date === classe.date);
    if (!s) {
      const before = db.sessions.filter(x => x.date < classe.date).sort((a, b) => a.date.localeCompare(b.date)).at(-1) || db.sessions.at(-1);
      s = C.newSession(db, CLASS_ID, before);
      s.date = classe.date;
      if (before?.courts) s.courts = before.courts;
    }
    db.selectedSession = s.id;
    s.absent = group.students.filter(p => carnetStatus[p.id]).map(p => p.id);
    sent = classe.state?.sent?.date === classe.date ? classe.state.sent.ids.filter(id => link.has(id)) : [];
    last = new Map(sent.map(id => [id, JSON.stringify(report(s, id) || {summary: 'Aucune observation retenue', badges: [], details: []})]));
    selected.clear();
    activeTeam = activeMatch = '';
    view = 'home';
    render();
    status('Connecté au carnet · ' + classe.students.filter(p => p.active).length + ' participants');
  }
  const early = setTimeout(render, 5000);
  waiting('Réception de la classe…');
  Carnet.context().then(classe => {
    clearTimeout(early);
    try { open(classe); } catch (error) { link = null; waiting(error.message); }
  }, () => { clearTimeout(early); render(); });
})();
