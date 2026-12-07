/* ============================================================
   THE VELVET — CORE SYSTEM ENGINE  (velvet-core.js)
   ------------------------------------------------------------
   Shared backend for all pages:
     • Session security gate (management-only portals)
     • Member authentication (NeonVaultDB users)
     • Auto-seed of member base on first run
     • TOTAL Import / Export of the ENTIRE app (all IndexedDB
       databases + all localStorage keys) in one JSON file
     • Application mirror vault (apply submissions kept safe)

   Include on every page BEFORE the page's own script:
     <script src="velvet-core.js"></script>
   ============================================================ */
(function (global) {
  'use strict';

  var CORE_VERSION = 3;
  var SESSION_KEY = 'velvet_session_v3';
  var SESSION_TTL_MS = 12 * 60 * 60 * 1000; /* 12 hours */

  var VAULT_DB = 'VelvetSystemDB';
  var VAULT_STORES = [
    { name: 'applications', keyPath: 'mirrorId', autoIncrement: true },
    { name: 'meta', keyPath: 'key' }
  ];

  /* Roles that unlock the management portals (mirrors the
     isManagement() logic of the NEON VAULT console exactly). */
  var MANAGEMENT_ROLES = [
    'Super Admin Ahtisham',
    'Super Admin Queen',
    'Assistant Queen',
    'Elite Member',
    'Elite & Recruiter',
    'Official Representative of Temporary Girls'
  ];

  /* Every database + store of the whole Velvet system. */
  var NEON_STORES = ['users', 'approvals', 'elections', 'complaints', 'notices',
    'notifications', 'mgmtMessages', 'memberMessages']
    .map(function (n) { return { name: n, keyPath: 'id', autoIncrement: true }; });

  var BACKUP_DB_CONFIGS = [
    { name: 'NeonVaultDB',          stores: NEON_STORES },
    { name: 'VelvetClubDB',         stores: [{ name: 'members', keyPath: 'id', autoIncrement: true,
                                      indexes: [{ name: 'currentId', keyPath: 'currentId', unique: true }] }] },
    { name: 'VelvetRosterTrackerDB', stores: [{ name: 'state' }, { name: 'photos' }] },
    { name: 'VelvetClubPhotoDB',    stores: [{ name: 'portraits' }, { name: 'archive' }] },
    { name: 'VelvetPortalDB',       stores: [{ name: 'candidates', keyPath: 'id' },
                                      { name: 'adminProfiles', keyPath: 'id' },
                                      { name: 'settings', keyPath: 'key' }] },
    { name: VAULT_DB,               stores: VAULT_STORES }
  ];

  /* localStorage keys that must NOT be exported (live sync noise) */
  var LS_SKIP = { velvet_sync_ping: 1 };

  /* ============================================================
     TINY HELPERS
     ============================================================ */
  function el(id) { return document.getElementById(id); }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, function (s) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[s];
    });
  }

  function toast(msg, kind) {
    var t = el('vsToast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'vsToast';
      t.style.cssText = 'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:99999;' +
        'padding:11px 22px;border-radius:14px;font:600 13px/1.4 Inter,system-ui,sans-serif;' +
        'box-shadow:0 10px 30px rgba(0,0,0,.5);opacity:0;transition:opacity .25s;pointer-events:none;' +
        'backdrop-filter:blur(8px);max-width:90vw;text-align:center';
      document.body.appendChild(t);
    }
    var palette = {
      success: 'background:rgba(6,40,26,.94);color:#6ee7b7;border:1px solid rgba(52,211,153,.5)',
      error: 'background:rgba(48,8,16,.94);color:#fda4af;border:1px solid rgba(244,63,94,.5)',
      info: 'background:rgba(12,10,28,.94);color:#fde68a;border:1px solid rgba(212,175,55,.5)'
    };
    t.style.cssText += ';' + (palette[kind] || palette.info);
    t.textContent = msg;
    requestAnimationFrame(function () { t.style.opacity = '1'; });
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.style.opacity = '0'; }, 2600);
  }

  /* ============================================================
     GENERIC INDEXEDDB LAYER
     ============================================================ */
  function openDBSimple(name) {
    return new Promise(function (res, rej) {
      var req = indexedDB.open(name);
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error); };
      req.onblocked = function () { rej(new Error('Database "' + name + '" is busy. Close other Velvet tabs and retry.')); };
    });
  }

  /* Open a DB, creating any missing stores/indexes (bumps version). */
  function openDBEnsure(name, storeConfigs) {
    return openDBSimple(name).then(function (db) {
      var missing = (storeConfigs || []).filter(function (c) {
        return !db.objectStoreNames.contains(c.name);
      });
      if (!missing.length) return db;
      var next = db.version + 1;
      db.close();
      return new Promise(function (res, rej) {
        var req = indexedDB.open(name, next);
        req.onupgradeneeded = function (e) {
          var d = e.target.result;
          (storeConfigs || []).forEach(function (c) {
            if (d.objectStoreNames.contains(c.name)) return;
            var opts = (c.keyPath != null)
              ? { keyPath: c.keyPath, autoIncrement: !!c.autoIncrement }
              : {};
            var st = d.createObjectStore(c.name, opts);
            (c.indexes || []).forEach(function (ix) {
              try { st.createIndex(ix.name, ix.keyPath, { unique: !!ix.unique }); } catch (_) {}
            });
          });
        };
        req.onsuccess = function () { res(req.result); };
        req.onerror = function () { rej(req.error); };
        req.onblocked = function () { rej(new Error('Database "' + name + '" is busy. Close other Velvet tabs and retry.')); };
      });
    });
  }

  function txAll(db, store, mode, fn) {
    return new Promise(function (res, rej) {
      var tx = db.transaction(store, mode);
      var req = fn(tx.objectStore(store));
      var out;
      req.onsuccess = function () { out = req.result; };
      tx.oncomplete = function () { res(out); };
      tx.onerror = function () { rej(tx.error); };
      tx.onabort = function () { rej(tx.error || new Error('Transaction aborted')); };
    });
  }

  function storeGetAll(db, store) { return txAll(db, store, 'readonly', function (st) { return st.getAll(); }); }
  function storeGetAllKeys(db, store) { return txAll(db, store, 'readonly', function (st) { return st.getAllKeys(); }); }
  function storePut(db, store, value, key) {
    return txAll(db, store, 'readwrite', function (st) {
      return (key !== undefined && key !== null) ? st.put(value, key) : st.put(value);
    });
  }
  function storeClear(db, store) { return txAll(db, store, 'readwrite', function (st) { return st.clear(); }); }

  function readStoreFull(db, storeName) {
    return new Promise(function (res) {
      if (!db.objectStoreNames.contains(storeName)) return res(null);
      var tx = db.transaction(storeName, 'readonly');
      var st = tx.objectStore(storeName);
      var values = [], keys = [];
      var r1 = st.getAll(), r2 = st.getAllKeys();
      r1.onsuccess = function () { values = r1.result || []; };
      r2.onsuccess = function () { keys = r2.result || []; };
      var indexes = [];
      for (var i = 0; i < st.indexNames.length; i++) {
        var ix = st.index(st.indexNames[i]);
        indexes.push({ name: ix.name, keyPath: ix.keyPath, unique: ix.unique });
      }
      tx.oncomplete = function () {
        var records = values.map(function (v, idx) {
          /* out-of-line key (no keyPath stores) must travel with its key */
          var k = (st.keyPath == null && keys[idx] !== undefined) ? keys[idx] : null;
          return { k: k, v: v };
        });
        res({
          name: storeName,
          keyPath: st.keyPath === null ? null : st.keyPath,
          autoIncrement: !!st.autoIncrement,
          indexes: indexes,
          records: records
        });
      };
      tx.onerror = function () { res({ name: storeName, keyPath: st.keyPath, autoIncrement: !!st.autoIncrement, indexes: indexes, records: [] }); };
    });
  }

  /* ============================================================
     MEMBER BASE (NeonVaultDB) — AUTH + SEED
     ============================================================ */
  function defaultAvatar(name) {
    return 'https://api.dicebear.com/7.x/bottts/svg?seed=' + encodeURIComponent(name || 'user');
  }

  function seedUsers() {
    var starterGirlAvatar = defaultAvatar('Nidhi Malik');
    return [
      { memberId: 'V-1', name: 'Ahtisham', username: 'ahtisham', email: 'ahtisham@velvat.com', password: '123', role: 'Super Admin Ahtisham', memberType: 'Permanent Member', status: 'Active', rating: 5.0, monthlySalary: 1000000, walletBalance: 1000000, avatarUrl: defaultAvatar('Ahtisham'), instaUrl: 'https://instagram.com/ahtisham', hasLoggedIn: true },
      { memberId: 'V-2', name: 'Jaat Nia', username: 'jaatnia', email: 'jaatnia@velvat.com', password: '123', role: 'Super Admin Queen', memberType: 'Permanent Member', status: 'Active', rating: 5.0, monthlySalary: 700000, walletBalance: 700000, avatarUrl: starterGirlAvatar, instaUrl: 'https://instagram.com/jaatnia', hasLoggedIn: true },
      { memberId: 'V-3', name: 'Prachi', username: 'prachi', email: 'prachi@velvat.com', password: '123', role: 'Assistant Queen', memberType: 'Permanent Member', status: 'Active', rating: 4.8, monthlySalary: 500000, walletBalance: 500000, avatarUrl: starterGirlAvatar, instaUrl: '', hasLoggedIn: true },
      { memberId: 'V-4', name: 'Preeti', username: 'preeti', email: 'preeti@velvat.com', password: '123', role: 'Assistant Queen', memberType: 'Permanent Member', status: 'Active', rating: 4.7, monthlySalary: 500000, walletBalance: 500000, avatarUrl: starterGirlAvatar, instaUrl: '', hasLoggedIn: true },
      { memberId: 'V-5', name: 'Nidhi Malik', username: 'nidhi', email: 'nidhi@velvat.com', password: '123', role: 'Elite & Recruiter', memberType: 'Permanent Member', status: 'Active', rating: 4.5, monthlySalary: 450000, walletBalance: 450000, avatarUrl: starterGirlAvatar, instaUrl: '', hasLoggedIn: true },
      { memberId: 'V-6', name: 'Vidhi', username: 'vidhi', email: 'vidhi@velvat.com', password: '123', role: 'Elite Member', memberType: 'Permanent Member', status: 'Active', rating: 4.5, monthlySalary: 450000, walletBalance: 450000, avatarUrl: starterGirlAvatar, instaUrl: '', hasLoggedIn: true }
    ];
  }

  /* Creates NeonVaultDB (if needed) and seeds default users the
     first time only — mirrors the console's own runSeed(). */
  function ensureMemberBase() {
    return openDBEnsure('NeonVaultDB', NEON_STORES).then(function (db) {
      return storeGetAll(db, 'users').then(function (users) {
        if (users.length) { db.close(); return false; }
        return new Promise(function (res, rej) {
          var tx = db.transaction('users', 'readwrite');
          var st = tx.objectStore('users');
          seedUsers().forEach(function (u) { st.add(u); });
          tx.oncomplete = function () { res(true); };
          tx.onerror = function () { rej(tx.error); };
        });
      }).then(function (seeded) { db.close(); return seeded; });
    });
  }

  function memberLogin(identifier, password) {
    return ensureMemberBase().then(function () {
      return openDBSimple('NeonVaultDB').then(function (db) {
        return storeGetAll(db, 'users').then(function (users) {
          db.close();
          var id = String(identifier || '').trim().toLowerCase();
          var found = null;
          for (var i = 0; i < users.length; i++) {
            var u = users[i];
            if ((String(u.username || '').toLowerCase() === id || String(u.email || '').toLowerCase() === id) &&
                String(u.password || '') === String(password || '')) { found = u; break; }
          }
          if (!found) throw new Error('Invalid credentials');
          return found;
        });
      });
    });
  }

  /* ============================================================
     SESSION SECURITY GATE
     ============================================================ */
  function isManagementUser(u) {
    if (!u) return false;
    if (MANAGEMENT_ROLES.indexOf(String(u.role || '')) !== -1) return true;
    /* mirror console's isAhtisham() */
    return String(u.name || '').toLowerCase() === 'ahtisham';
  }

  function readSession() {
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || !s.token || !s.exp || Date.now() > s.exp) return null;
      return s;
    } catch (_) { return null; }
  }

  function createSession(user) {
    var s = {
      token: 'vtx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
      userId: (user && user.id != null) ? user.id : null,
      username: (user && (user.username || user.email)) || '',
      name: (user && user.name) || '',
      role: (user && user.role) || '',
      memberId: (user && user.memberId) || '',
      avatarUrl: (user && user.avatarUrl) || '',
      rating: (user && user.rating) != null ? user.rating : '',
      walletBalance: (user && user.walletBalance) != null ? user.walletBalance : '',
      isManagement: isManagementUser(user),
      issuedAt: Date.now(),
      exp: Date.now() + SESSION_TTL_MS
    };
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (_) {}
    return s;
  }

  function destroySession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
  }

  /* Page guard — call at top of protected pages.
     Returns true when a MANAGEMENT session exists, otherwise
     redirects to the gateway and returns false. */
  function requireManagement(pageTag) {
    var s = readSession();
    if (s && s.isManagement) return true;
    try {
      location.replace('gateway.html?lock=' + encodeURIComponent(pageTag || 'portal'));
    } catch (_) {}
    return false;
  }

  /* Page guard (member-level) — any valid Velvet session:
     management AND ordinary members (Temporary / Permanent).
     No session at all → redirect to gateway. */
  function requireMember(pageTag) {
    var s = readSession();
    if (s) return true;
    try {
      location.replace('gateway.html?lock=' + encodeURIComponent(pageTag || 'portal'));
    } catch (_) {}
    return false;
  }

  /* ============================================================
     APPLICATION MIRROR VAULT (apply submissions kept safe)
     ============================================================ */
  function mirrorApplication(candidateRecord) {
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storePut(db, 'applications', {
        record: candidateRecord,
        mirroredAt: new Date().toISOString()
      }).then(function () { db.close(); });
    }).catch(function () { /* mirror must never block the form */ });
  }

  function readMirroredApplications() {
    return openDBEnsure(VAULT_DB, VAULT_STORES).then(function (db) {
      return storeGetAll(db, 'applications').then(function (rows) { db.close(); return rows; });
    });
  }

  function readLogo() {
    return openDBEnsure('VelvetPortalDB', BACKUP_DB_CONFIGS[4].stores).then(function (db) {
      return new Promise(function (res) {
        if (!db.objectStoreNames.contains('settings')) return res('');
        var tx = db.transaction('settings', 'readonly');
        var rq = tx.objectStore('settings').get('logo');
        rq.onsuccess = function () { res(rq.result ? (rq.result.val || '') : ''); };
        rq.onerror = function () { res(''); };
        tx.oncomplete = function () {};
      }).then(function (logo) { db.close(); return logo; });
    }).catch(function () { return ''; });
  }

  /* ============================================================
     TOTAL EXPORT — the ENTIRE system in one JSON file
     ============================================================ */
  function collectTotalBackup() {
    var payload = {
      app: 'THE VELVET — TOTAL SYSTEM BACKUP',
      coreVersion: CORE_VERSION,
      exportedAt: new Date().toISOString(),
      databases: [],
      localStorage: {}
    };
    var chain = Promise.resolve();
    BACKUP_DB_CONFIGS.forEach(function (spec) {
      chain = chain.then(function () {
        return openDBEnsure(spec.name, spec.stores).then(function (db) {
          var storeNames = [];
          for (var i = 0; i < db.objectStoreNames.length; i++) storeNames.push(db.objectStoreNames[i]);
          return Promise.all(storeNames.map(function (sn) { return readStoreFull(db, sn); }))
            .then(function (stores) {
              payload.databases.push({ name: spec.name, version: db.version, stores: stores });
              db.close();
            });
        }).catch(function (err) {
          payload.databases.push({ name: spec.name, version: null, stores: [], error: String(err && err.message || err) });
        });
      });
    });
    chain = chain.then(function () {
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (LS_SKIP[k]) continue;
          payload.localStorage[k] = localStorage.getItem(k);
        }
      } catch (_) {}
      return payload;
    });
    return chain;
  }

  function stampName(prefix, ext) {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return prefix + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '.' + (ext || 'json');
  }

  function downloadJSON(obj, filename) {
    var json = JSON.stringify(obj, null, 2);
    var blob = new Blob([json], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1200);
  }

  function exportAll() {
    return collectTotalBackup().then(function (payload) {
      var nDbs = payload.databases.length;
      var nRecs = payload.databases.reduce(function (acc, d) {
        return acc + (d.stores || []).reduce(function (a, s) { return a + (s.records || []).length; }, 0);
      }, 0);
      downloadJSON(payload, stampName('velvet-total-backup-', 'json'));
      toast('Total backup downloaded — ' + nDbs + ' databases, ' + nRecs + ' records', 'success');
      return { databases: nDbs, records: nRecs };
    });
  }

  /* ============================================================
     TOTAL IMPORT — restore everything from a backup file
     ============================================================ */
  function restoreTotalBackup(payload) {
    var chain = Promise.resolve();
    (payload.databases || []).forEach(function (dbSpec) {
      if (!dbSpec || !dbSpec.name || !Array.isArray(dbSpec.stores)) return;
      var cfg = dbSpec.stores
        .filter(function (s) { return s && s.name; })
        .map(function (s) {
          var c = { name: s.name, keyPath: (s.keyPath === undefined ? null : s.keyPath), autoIncrement: !!s.autoIncrement, indexes: s.indexes || [] };
          if (c.keyPath === null) c.keyPath = null;
          return c;
        });
      chain = chain.then(function () {
        return openDBEnsure(dbSpec.name, cfg).then(function (db) {
          var inner = Promise.resolve();
          dbSpec.stores.forEach(function (s) {
            if (!db.objectStoreNames.contains(s.name)) return;
            inner = inner.then(function () {
              return storeClear(db, s.name).then(function () {
                var putChain = Promise.resolve();
                (s.records || []).forEach(function (r) {
                  putChain = putChain.then(function () {
                    try {
                      if (s.keyPath == null) return storePut(db, s.name, r.v, r.k);
                      return storePut(db, s.name, r.v);
                    } catch (_) { return Promise.resolve(); }
                  });
                });
                return putChain;
              });
            });
          });
          return inner.then(function () { db.close(); });
        }).catch(function (err) {
          console.error('[VS] import failed for ' + dbSpec.name, err);
        });
      });
    });
    chain = chain.then(function () {
      try {
        var ls = payload.localStorage || {};
        Object.keys(ls).forEach(function (k) {
          if (LS_SKIP[k]) return;
          try { localStorage.setItem(k, ls[k]); } catch (_) {}
        });
      } catch (_) {}
    });
    return chain;
  }

  function backupSummary(payload) {
    var total = 0, perDb = [];
    (payload.databases || []).forEach(function (d) {
      var n = (d.stores || []).reduce(function (a, s) { return a + (s.records || []).length; }, 0);
      total += n;
      perDb.push(d.name + ': ' + n);
    });
    var lsKeys = Object.keys(payload.localStorage || {}).length;
    return { total: total, perDb: perDb.join('  •  '), lsKeys: lsKeys, exportedAt: payload.exportedAt };
  }

  function importAllFromFile(file) {
    return new Promise(function (res, rej) {
      var reader = new FileReader();
      reader.onerror = function () { rej(new Error('Could not read the selected file.')); };
      reader.onload = function (evt) {
        var payload;
        try { payload = JSON.parse(evt.target.result); }
        catch (e) { rej(new Error('Not a valid JSON backup file.')); return; }
        if (!payload || payload.app !== 'THE VELVET — TOTAL SYSTEM BACKUP' || !Array.isArray(payload.databases)) {
          rej(new Error('This file is not a Velvet TOTAL backup. Use the file created by "Export Total Backup".')); return;
        }
        res(payload);
      };
      reader.readAsText(file);
    });
  }

  /* ============================================================
     PUBLIC API  —  global window.VS
     ============================================================ */
  var VS = {
    version: CORE_VERSION,
    MANAGEMENT_ROLES: MANAGEMENT_ROLES,
    escapeHtml: escapeHtml,
    toast: toast,
    el: el,
    defaultAvatar: defaultAvatar,

    session: {
      read: readSession,
      create: createSession,
      destroy: destroySession,
      isManagementUser: isManagementUser
    },

    auth: {
      login: memberLogin,
      ensureBase: ensureMemberBase
    },

    guard: {
      requireManagement: requireManagement,
      requireMember: requireMember
    },

    vault: {
      mirrorApplication: mirrorApplication,
      readApplications: readMirroredApplications,
      readLogo: readLogo,
      openEnsure: openDBEnsure,
      getAll: storeGetAll
    },

    backup: {
      exportAll: exportAll,
      collect: collectTotalBackup,
      importFromFile: importAllFromFile,
      restore: restoreTotalBackup,
      summary: backupSummary,
      databases: BACKUP_DB_CONFIGS
    }
  };

  /* ============================================================
     ☁️ CLOUD SYNC ENGINE — har device pe same data, no import/export
     ------------------------------------------------------------
     • Data IndexedDB mein hi rehta hai (offline-first), aur
       har write automatically cloud pe push hota hai (debounced).
     • Har 8 second poll: doosre device/tab ke changes auto-aate
       hain (same tab + sab tabs live update).
     • Cloud = jsonblob.com free storage — NO ACCOUNT NEEDED.
       Ek dafa Master Control se "Cloud Setup" karo → 2 blobs
       bante hain (data + media) → config line velvet-cloud-config.js
       mein paste → GitHub pe push → bas, har device sync!
     • Cloud na ho to system bilkul pehle jaisa chalta hai
       (local IndexedDB) — kuch bhi nahi tootta.
     ============================================================ */
  var CLOUD_DATA_DBS = ['NeonVaultDB', 'VelvetClubDB', 'VelvetPortalDB', 'VelvetSystemDB'];
  var CLOUD_MEDIA_DBS = ['VelvetRosterTrackerDB', 'VelvetClubPhotoDB'];

  function cloudBase() {
    try {
      var qp = new URLSearchParams(location.search).get('cloudBase');
      if (qp) return qp;
      if (window.VELVET_CLOUD_OVERRIDE && window.VELVET_CLOUD_OVERRIDE.base) return window.VELVET_CLOUD_OVERRIDE.base;
    } catch (_) {}
    var c = window.VELVET_CLOUD_CONFIG || {};
    return c.base || 'https://jsonblob.com/api/jsonBlob/';
  }

  function cloudIds() {
    var cfg = null;
    try {
      var saved = localStorage.getItem('velvet_cloud_config_override');
      if (saved) cfg = JSON.parse(saved);
    } catch (_) {}
    if (!cfg) cfg = window.VELVET_CLOUD_CONFIG || {};
    if (window.VELVET_CLOUD_OVERRIDE && window.VELVET_CLOUD_OVERRIDE.data) cfg = window.VELVET_CLOUD_OVERRIDE;
    return { data: cfg.data || '', media: cfg.media || '', base: cfg.base || '' };
  }

  /* provider-aware URL: kvdb.io buckets store under a key, jsonblob under the id itself */
  function cloudUrlFor(kind) {
    var ids = cloudIds();
    var id = ids[kind];
    if (!id) return '';
    var base = cloudBase();
    if (/kvdb\.io/i.test(base)) return base + id + '/v1';
    return base + id;
  }

  /* localStorage keys jo sync nahi hone (engine ke apne internals) */
  var CLOUD_LS_SKIP = /^velvet_(sync_ping|cloud_revs|cloud_last_|cloud_config_override)/;

  function cloudLsSnapshot() {
    var out = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || CLOUD_LS_SKIP.test(k)) continue;
        out[k] = localStorage.getItem(k);
      }
    } catch (_) {}
    return out;
  }

  function cloudApplyLs(ls) {
    if (!ls || typeof ls !== 'object') return 0;
    var n = 0;
    for (var k in ls) {
      if (!Object.prototype.hasOwnProperty.call(ls, k)) continue;
      if (CLOUD_LS_SKIP.test(k)) continue;
      try {
        if (localStorage.getItem(k) !== ls[k]) { localStorage.setItem(k, ls[k]); n++; }
      } catch (_) {}
    }
    return n;
  }

  var cloudState = {
    revs: { data: 0, media: 0 },
    dirty: {},        /* kind -> true (pending push) */
    pushing: {},
    online: null,     /* null=unknown, true, false */
    lastPull: null,
    lastPush: null,
    booted: false,
    remoteHasData: false,
    bootPromise: null,
    timers: { push: null, poll: null }
  };

  function cloudLoadCache() {
    try {
      var r = JSON.parse(localStorage.getItem('velvet_cloud_revs') || '{}');
      ['data', 'media'].forEach(function (k) { if (typeof r[k] === 'number') cloudState.revs[k] = r[k]; });
    } catch (_) {}
  }
  function cloudSaveCache() {
    try { localStorage.setItem('velvet_cloud_revs', JSON.stringify(cloudState.revs)); } catch (_) {}
  }

  function cloudKindOf(dbName) {
    if (CLOUD_DATA_DBS.indexOf(dbName) !== -1) return 'data';
    if (CLOUD_MEDIA_DBS.indexOf(dbName) !== -1) return 'media';
    return null;
  }

  function cloudNotify() {
    try {
      var tok = String(Date.now()) + Math.random().toString(36).slice(2);
      localStorage.setItem('velvet_sync_ping', tok);
      if (typeof BroadcastChannel !== 'undefined') {
        try { new BroadcastChannel('velvet_sync').postMessage({ type: 'DATA_CHANGED', token: tok }); } catch (_) {}
      }
    } catch (_) {}
    try { window.dispatchEvent(new CustomEvent('velvet-cloud-update', { detail: { at: Date.now() } })); } catch (_) {}
  }

  function cloudReadDbSnapshot(dbName) {
    var spec = null;
    BACKUP_DB_CONFIGS.forEach(function (s) { if (s.name === dbName) spec = s; });
    if (!spec) return Promise.resolve(null);
    return openDBEnsure(spec.name, spec.stores).then(function (db) {
      var storeNames = [];
      for (var i = 0; i < db.objectStoreNames.length; i++) storeNames.push(db.objectStoreNames[i]);
      return Promise.all(storeNames.map(function (sn) { return readStoreFull(db, sn); }))
        .then(function (stores) { db.close(); return { name: spec.name, stores: stores }; })
        .catch(function (e) { try { db.close(); } catch (_) {} throw e; });
    });
  }

  function cloudApplyDb(dbSpec) {
    if (!dbSpec || !dbSpec.name || !Array.isArray(dbSpec.stores)) return Promise.resolve();
    var cfg = dbSpec.stores.map(function (s) {
      return { name: s.name, keyPath: (s.keyPath === undefined ? null : s.keyPath), autoIncrement: !!s.autoIncrement, indexes: s.indexes || [] };
    });
    return openDBEnsure(dbSpec.name, cfg).then(function (db) {
      var chain = Promise.resolve();
      dbSpec.stores.forEach(function (s) {
        if (!db.objectStoreNames.contains(s.name)) return;
        chain = chain.then(function () {
          return storeClear(db, s.name).then(function () {
            var pc = Promise.resolve();
            (s.records || []).forEach(function (r) {
              pc = pc.then(function () {
                try {
                  if (s.keyPath == null && r.k !== undefined && r.k !== null) return storePut(db, s.name, r.v, r.k);
                  return storePut(db, s.name, r.v);
                } catch (_) { return Promise.resolve(); }
              });
            });
            return pc;
          });
        });
      });
      return chain.then(function () { db.close(); });
    }).catch(function (err) { console.error('[CLOUD] apply ' + dbSpec.name, err); });
  }

  function cloudFetchJSON(url, opts) {
    return fetch(url, opts).then(function (res) {
      if (!res.ok) {
        var e = new Error('HTTP ' + res.status);
        e.status = res.status;
        throw e;
      }
      return res.text().then(function (t) {
        try { return JSON.parse(t); } catch (_) { return null; }
      });
    });
  }

  function cloudPush(kind) {
    var id = cloudIds()[kind];
    var url = cloudUrlFor(kind);
    if (!id || !url) return Promise.resolve({ skipped: 'no-id' });
    if (cloudState.pushing[kind]) return Promise.resolve({ skipped: 'busy' });
    cloudState.pushing[kind] = true;
    var dbs = (kind === 'data' ? CLOUD_DATA_DBS : CLOUD_MEDIA_DBS);
    var chain = Promise.resolve();
    var snapshots = [];
    dbs.forEach(function (n) {
      chain = chain.then(function () {
        return cloudReadDbSnapshot(n).then(function (snap) { if (snap) snapshots.push(snap); });
      });
    });
    return chain.then(function () {
      var payload = {
        app: 'velvet-cloud-sync',
        kind: kind,
        rev: cloudState.revs[kind] + 1,
        updatedAt: new Date().toISOString(),
        databases: snapshots
      };
      if (kind === 'data') payload.localStorage = cloudLsSnapshot();
      return cloudFetchJSON(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(payload)
      }).then(function () {
        cloudState.revs[kind] = payload.rev;
        cloudSaveCache();
        cloudState.online = true;
        cloudState.lastPush = new Date().toISOString();
        try { localStorage.setItem('velvet_cloud_last_' + kind, payload.updatedAt); } catch (_) {}
        delete cloudState.dirty[kind];
        VS.toast && VS.toast('☁️ Cloud pe save ho gaya (' + kind + ')', 'success');
        return { ok: true };
      });
    }).catch(function (err) {
      cloudState.online = false;
      console.warn('[CLOUD] push failed (' + kind + '):', err.message);
      return { ok: false, error: err.message };
    }).then(function (r) {
      delete cloudState.pushing[kind];
      return r;
    });
  }

  function cloudPull(kind, force) {
    var url = cloudUrlFor(kind);
    if (!url) return Promise.resolve({ skipped: 'no-id' });
    return cloudFetchJSON(url, { method: 'GET', cache: 'no-store' }).then(function (payload) {
      cloudState.online = true;
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.databases)) {
        /* empty blob — cloud khaali hai */
        cloudState.revs[kind] = Math.max(cloudState.revs[kind], 0);
        return { empty: true };
      }
      var remoteRev = payload.rev || 1;
      if (!force && remoteRev <= cloudState.revs[kind]) return { same: true };
      cloudState.revs[kind] = remoteRev;
      cloudSaveCache();
      cloudState.lastPull = new Date().toISOString();
      if (kind === 'data' && payload.databases.length) cloudState.remoteHasData = true;
      /* localStorage mirror bhi sync karo (logos, admin data, building pic …) */
      var lsChanged = cloudApplyLs(payload.localStorage);
      var chain = Promise.resolve();
      payload.databases.forEach(function (dbSpec) { chain = chain.then(function () { return cloudApplyDb(dbSpec); }); });
      return chain.then(function () {
        cloudNotify();
        return { applied: payload.databases.map(function (d) { return d.name; }) };
      });
    }).catch(function (err) {
      /* 404 = cloud key abhi khaali hai (kvdb fresh key / deleted blob) → empty treat karo */
      if (err && err.status === 404) {
        cloudState.online = true;
        return { empty: true };
      }
      cloudState.online = false;
      console.warn('[CLOUD] pull failed (' + kind + '):', err.message);
      return { ok: false, error: err.message };
    });
  }

  function cloudSchedulePush(kind) {
    if (cloudState.dirty[kind]) return;
    cloudState.dirty[kind] = true;
    clearTimeout(cloudState.timers.push);
    cloudState.timers.push = setTimeout(function () {
      ['data', 'media'].forEach(function (k) {
        if (cloudState.dirty[k]) cloudPush(k);
      });
    }, 2200);
  }

  function cloudBoot() {
    if (cloudState.booted) return;
    cloudState.booted = true;
    cloudLoadCache();
    var ids = cloudIds();
    cloudState.bootPromise = new Promise(function (resolve) {
      if (!ids.data && !ids.media) { resolve({ hasData: false, configured: false }); return; } /* setup nahi hua — offline mode */
      /* 1) pull dono blobs */
      Promise.all([cloudPull('data'), cloudPull('media')]).then(function (res) {
        var dataRes = res[0] || {}, mediaRes = res[1] || {};
        resolve({ hasData: !!cloudState.remoteHasData, configured: true });
        /* 2) agar cloud khaali hai aur local pe data hai → pehli dafa auto-upload */
        var emptyCloud = (dataRes.empty || !ids.data) && (mediaRes.empty || !ids.media);
        if (emptyCloud) {
          return openDBSimple('NeonVaultDB').then(function (db) {
            return storeGetAll(db, 'users').then(function (users) { db.close(); return users; });
          }).catch(function () { return []; }).then(function (users) {
            if (users.length) {
              cloudPush('data');
              cloudPush('media');
            }
          });
        }
      }).catch(function () { cloudState.online = false; resolve({ hasData: false, configured: true }); });
    });
    /* 3) polling loop */
    cloudState.timers.poll = setInterval(function () {
      if (!navigator.onLine) return;
      var ids2 = cloudIds();
      if (!ids2.data && !ids2.media) return;
      var pending = cloudState.dirty['data'] || cloudState.dirty['media'];
      if (pending) return; /* push pehle hoga */
      cloudPull('data');
      cloudPull('media');
    }, 8000);
  }

  var cloudApi = {
    markDirty: function (dbName) {
      var kind = cloudKindOf(dbName);
      if (!kind) return;
      cloudSchedulePush(kind);
    },
    kindOf: cloudKindOf,
    push: function (kind) { return cloudPush(kind === 'media' ? 'media' : 'data'); },
    pushAll: function () { return Promise.all([cloudPush('data'), cloudPush('media')]); },
    pullAll: function () { return Promise.all([cloudPull('data', true), cloudPull('media', true)]).then(function (r) { cloudNotify(); return r; }); },
    pull: cloudPull,
    whenReady: function () {
      if (!cloudState.booted) cloudAutoBoot();
      return cloudState.bootPromise || Promise.resolve({ hasData: false, configured: false });
    },
    status: function () {
      var ids = cloudIds();
      return {
        configured: !!(ids.data || ids.media),
        ids: ids,
        online: cloudState.online,
        lastPull: cloudState.lastPull,
        lastPush: cloudState.lastPush,
        revs: Object.assign({}, cloudState.revs)
      };
    },
    createBlobs: function () {
      /* Provider 1: kvdb.io (no-account buckets) → fallback jsonblob.com */
      function kvdbOne() {
        return fetch('https://kvdb.io/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ email: 'velvet-cloud@system.local' })
        }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.text();
        }).then(function (t) {
          var id = (t || '').trim();
          if (!/^[A-Za-z0-9]{10,}$/.test(id)) throw new Error('kvdb bucket ID nahi mili');
          return id;
        });
      }
      function jsonblobOne() {
        var seed = { app: 'velvet-cloud-sync', rev: 0, updatedAt: null, databases: [] };
        return fetch('https://jsonblob.com/api/jsonBlob/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify(seed)
        }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var loc = res.headers.get('Location') || '';
          var m = loc.match(/([a-f0-9]{16,})/i);
          if (!m) throw new Error('Blob ID nahi mila (Location header missing).');
          return m[1];
        });
      }
      return kvdbOne().then(function (d) {
        return kvdbOne().then(function (m) { return { base: 'https://kvdb.io/', data: d, media: m }; });
      }).catch(function () {
        return jsonblobOne().then(function (d) {
          return jsonblobOne().then(function (m) { return { base: 'https://jsonblob.com/api/jsonBlob/', data: d, media: m }; });
        });
      });
    },
    saveOverride: function (cfg) {
      try { localStorage.setItem('velvet_cloud_config_override', JSON.stringify(cfg)); } catch (_) {}
      window.VELVET_CLOUD_OVERRIDE = cfg;
    },
    getOverride: function () {
      try { return JSON.parse(localStorage.getItem('velvet_cloud_config_override') || 'null'); } catch (_) { return null; }
    },
    clearOverride: function () {
      try { localStorage.removeItem('velvet_cloud_config_override'); } catch (_) {}
      try { delete window.VELVET_CLOUD_OVERRIDE; } catch (_) {}
    }
  };

  global.VS = VS;
  VS.cloud = cloudApi;

  function cloudAutoBoot() {
    try { cloudBoot(); } catch (_) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', cloudAutoBoot);
  else cloudAutoBoot();

})(window);
