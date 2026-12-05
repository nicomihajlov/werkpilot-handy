/* Werkpilot: Verbindung zu Supabase.
   Stellt dieselbe Datenbank-Schnittstelle bereit wie die bisherige App
   (db.doc('settings/main'), db.collection('anfragen').doc(id).set/update/delete, onSnapshot)
   und dazu Login, Firma, Einladungen und Fotospeicher. */
/* Darstellung: Standard dunkel, umschaltbar (gespeichert auf diesem Gerät) */
(function () {
  var t = null; try { t = localStorage.getItem('wp_theme'); } catch (e) {}
  window.wpTheme = function (n) {
    if (n) { try { localStorage.setItem('wp_theme', n); } catch (e) {} t = n; }
    var v = t === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = v;
    var m = document.querySelector('meta[name=theme-color]'); if (m) m.setAttribute('content', v === 'dark' ? '#0F1216' : '#C2410C');
    return v;
  };
  window.wpTheme();
})();
(function () {
  const baked = window.WP_CONFIG || {};
  const bakedOk = !!(baked.url && baked.key && !/DEIN|XXXX/.test(baked.url + baked.key));
  let local = null; try { local = JSON.parse(localStorage.getItem('wp_config') || 'null'); } catch (e) {}
  const C = bakedOk ? { ...baked, handyUrl: baked.handyUrl || (local && local.handyUrl) || '' } : { ...baked, ...(local || {}) };
  const ready = !!(C.url && C.key && !/DEIN|XXXX/.test(C.url + C.key) && window.supabase);
  const sb = ready ? window.supabase.createClient(C.url, C.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } }) : null;
  let firma = null, channel = null;
  const cache = {}, subs = {}, loading = {}, urlCache = {};

  const mkErr = (e) => {
    const m = (e && (e.message || e.error_description)) || String(e || '');
    const x = new Error(m);
    x.code = /row-level security|permission denied|keine_berechtigung/i.test(m) ? 'invalid_argument'
      : /not_found/.test(m) ? 'not_found'
      : /Failed to fetch|NetworkError|network/i.test(m) ? 'network'
      : /JWT|session/i.test(m) ? 'auth'
      : (m.match(/^[a-z_]+$/) ? m : 'unknown');
    return x;
  };
  const rid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/-/g, '').slice(0, 20);
  const clone = (d) => JSON.parse(JSON.stringify(d === undefined ? {} : d));
  const ensure = (c) => (cache[c] = cache[c] || new Map());
  const emit = (c) => (subs[c] || []).slice().forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });

  async function load(c) {
    const out = new Map(); let from = 0;
    for (;;) {
      const { data, error } = await sb.from('daten').select('id,data').eq('coll', c).range(from, from + 999);
      if (error) throw mkErr(error);
      data.forEach((r) => out.set(r.id, r.data));
      if (data.length < 1000) break; from += 1000;
    }
    cache[c] = out;
  }
  function sub(c, fn, fail) {
    (subs[c] = subs[c] || []).push(fn);
    if (cache[c] && !loading[c]) setTimeout(fn, 0);
    else if (!loading[c]) loading[c] = load(c).then(() => { loading[c] = null; emit(c); }).catch((e) => { loading[c] = null; if (fail) fail(mkErr(e)); });
    return () => { subs[c] = (subs[c] || []).filter((f) => f !== fn); };
  }
  function startRealtime() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('daten-' + firma)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'daten' }, (p) => {
        const row = p.eventType === 'DELETE' ? p.old : p.new;
        if (!row || !row.coll || (row.firma_id && row.firma_id !== firma) || !cache[row.coll]) return;
        if (p.eventType === 'DELETE') cache[row.coll].delete(row.id); else cache[row.coll].set(row.id, row.data);
        emit(row.coll);
      })
      .subscribe((status) => { if (status === 'SUBSCRIBED') Object.keys(cache).forEach((c) => load(c).then(() => emit(c)).catch(() => {})); });
  }

  function docRef(c, id) {
    return {
      id,
      async set(d) {
        const data = clone(d);
        const { error } = await sb.from('daten').upsert({ firma_id: firma, coll: c, id, data }, { onConflict: 'firma_id,coll,id' });
        if (error) throw mkErr(error);
        ensure(c).set(id, data); emit(c);
      },
      async update(patch) {
        const p = clone(patch);
        const { error } = await sb.rpc('daten_merge', { p_coll: c, p_id: id, p_patch: p });
        if (error) throw mkErr(error);
        const m = ensure(c); m.set(id, { ...(m.get(id) || {}), ...p }); emit(c);
      },
      async delete() {
        const { error } = await sb.from('daten').delete().match({ firma_id: firma, coll: c, id });
        if (error) throw mkErr(error);
        ensure(c).delete(id); emit(c);
      },
      onSnapshot(next, fail) { return sub(c, () => next({ id, exists: ensure(c).has(id), data: () => ensure(c).get(id), metadata: { fromCache: false } }), fail); }
    };
  }
  const db = {
    doc: (path) => { const [c, i] = String(path).split('/'); return docRef(c, i); },
    collection: (c) => ({
      doc: (id) => docRef(c, id || rid()),
      onSnapshot: (next, fail) => sub(c, () => next({ docs: [...ensure(c)].map(([id, d]) => ({ id, data: () => d })), metadata: { fromCache: false } }), fail)
    })
  };

  const call = async (fn, args) => { const { data, error } = await sb.rpc(fn, args || {}); if (error) throw mkErr(error); return data; };
  window.WP = {
    ready, sb, db, bakedOk,
    saveConfig(url, key, handyUrl) { localStorage.setItem('wp_config', JSON.stringify({ url: url.trim().replace(/\/$/, ''), key: key.trim(), handyUrl: (handyUrl || '').trim() })); },
    clearConfig() { localStorage.removeItem('wp_config'); },
    saveHandyUrl(u) { let cur = {}; try { cur = JSON.parse(localStorage.getItem('wp_config') || '{}') || {}; } catch (e) {} cur.handyUrl = String(u || '').trim().replace(/\/$/, ''); localStorage.setItem('wp_config', JSON.stringify(cur)); C.handyUrl = cur.handyUrl; },
    config: C,
    get firma() { return firma; },
    async session() { if (!sb) return null; const { data } = await sb.auth.getSession(); return data.session; },
    async signIn(email, password) { const { data, error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw mkErr(error); return data.session; },
    async signUp(email, password) { const { data, error } = await sb.auth.signUp({ email, password }); if (error) throw mkErr(error); return data.session; },
    async resetPassword(email) { const { error } = await sb.auth.resetPasswordForEmail(email); if (error) throw mkErr(error); },
    async signOut() { if (channel) sb.removeChannel(channel); channel = null; firma = null; Object.keys(cache).forEach((k) => delete cache[k]); await sb.auth.signOut(); },
    onAuth(fn) { if (sb) sb.auth.onAuthStateChange((ev, s) => fn(ev, s)); },
    profil: () => call('mein_profil'),
    firmaAnlegen: (f, n) => call('firma_anlegen', { p_firma: f, p_name: n }),
    einladen: (name, rolle) => call('einladung_erstellen', { p_name: name, p_rolle: rolle || 'mitarbeiter' }),
    annehmen: (code) => call('einladung_annehmen', { p_code: code }),
    async zugaenge() {
      const [p, e] = await Promise.all([sb.from('profile').select('user_id,name,rolle,created_at'), sb.from('einladungen').select('code,name,rolle,angenommen_von,gueltig_bis,created_at')]);
      if (p.error) throw mkErr(p.error);
      return { profile: p.data || [], einladungen: (e.data || []).filter((x) => !x.angenommen_von) };
    },
    async einladungLoeschen(code) { const { error } = await sb.from('einladungen').delete().eq('code', code); if (error) throw mkErr(error); },
    async zugangEntfernen(uid) { const { error } = await sb.from('profile').delete().eq('user_id', uid); if (error) throw mkErr(error); },
    start(firmaId) { firma = firmaId; startRealtime(); },
    async uploadFoto(blob, name) {
      const path = firma + '/' + name;
      const { error } = await sb.storage.from('fotos').upload(path, blob, { contentType: blob.type || 'image/jpeg', upsert: false });
      if (error) throw mkErr(error);
      return path;
    },
    async fotoUrl(path) {
      const hit = urlCache[path]; if (hit && hit.t > Date.now()) return hit.u;
      const { data, error } = await sb.storage.from('fotos').createSignedUrl(path, 3600);
      if (error) throw mkErr(error);
      urlCache[path] = { u: data.signedUrl, t: Date.now() + 3000 * 1000 };
      return data.signedUrl;
    },
    async fotoBlob(path) { const { data, error } = await sb.storage.from('fotos').download(path); if (error) throw mkErr(error); return data; },
    downloads: {
      async save({ filename, data }) {
        const blob = data instanceof Blob ? data : data instanceof ArrayBuffer ? new Blob([data], { type: /\.pdf$/i.test(filename) ? 'application/pdf' : 'application/octet-stream' }) : new Blob([data], { type: /\.xml$/i.test(filename) ? 'application/xml' : 'text/plain;charset=utf-8' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        return { status: 'saved' };
      }
    }
  };
  const ERR_DE = { invalid_argument: 'Keine Berechtigung für diese Aktion.', network: 'Keine Verbindung zum Server. Bitte Internet prüfen.', hat_firma: 'Dieses Konto gehört schon zu einem Betrieb.', code_ungueltig: 'Der Einladungscode ist ungültig, schon benutzt oder abgelaufen.', nicht_angemeldet: 'Bitte zuerst anmelden.', angaben_fehlen: 'Bitte alle Angaben ausfüllen.', keine_berechtigung: 'Dafür fehlt Ihnen die Berechtigung.' };
  window.WP.fehlerText = (e) => {
    const m = (e && e.message) || '';
    if (/Invalid login credentials/i.test(m)) return 'E-Mail oder Passwort stimmt nicht.';
    if (/Email not confirmed/i.test(m)) return 'Bitte bestätigen Sie zuerst Ihre E-Mail-Adresse (Link in der E-Mail von Supabase).';
    if (/already registered|already been registered/i.test(m)) return 'Für diese E-Mail gibt es schon ein Konto. Bitte anmelden.';
    if (/Password should be at least/i.test(m)) return 'Das Passwort muss mindestens 6 Zeichen haben.';
    if (/rate limit/i.test(m)) return 'Zu viele Versuche. Bitte kurz warten.';
    if (/invalid.*email|Unable to validate email/i.test(m)) return 'Bitte eine gültige E-Mail-Adresse eingeben.';
    return ERR_DE[e && e.code] || ERR_DE[m] || 'Das hat nicht geklappt: ' + m;
  };
})();
