import { CONTACT_TRASH_FLAG } from "./contacts.js";

var DEFAULTS = {
  mode: "thu",
  usualPlace: "Place des Martyrs de la R\xE9sistance",
  usualLat: 43.6108225,
  usualLng: 3.8766489,
  baletiText:
    "Le texte de pr\xE9sentation du Bal\xE8ti Sauvage sera affich\xE9 ici.",
  links: [],
};

async function ensureColumns(DB, t, defs) {
  const i = await DB.prepare(`PRAGMA table_info('${t}')`).all(),
    n = new Set((i.results || []).map((c) => String(c.name)));

  for (const [k, d] of Object.entries(defs)) {
    if (n.has(k)) continue;
    try {
      await DB.prepare(`ALTER TABLE ${t} ADD COLUMN ${k} ${d}`).run();
    } catch (error) {
      // Another Worker isolate can finish the same migration concurrently.
      const current = await DB.prepare(`PRAGMA table_info('${t}')`).all();
      if (!(current.results || []).some(c => String(c.name) === k)) throw error;
    }
  }
}


async function init(DB) {
  await DB.prepare(
    "CREATE TABLE IF NOT EXISTS storage_usage_cache(resource TEXT PRIMARY KEY,payload TEXT NOT NULL)",
  ).run();
  await DB.prepare(
    "CREATE TABLE IF NOT EXISTS site_monthly_unique(month TEXT NOT NULL,visitor_hash TEXT NOT NULL,PRIMARY KEY(month,visitor_hash))",
  ).run();

  await DB.batch([
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS event_overrides (event_date TEXT PRIMARY KEY,time TEXT,place TEXT,lat REAL,lng REAL,comment TEXT DEFAULT '',cancelled INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS locations (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,lat REAL,lng REAL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS admin_login_rate (key TEXT PRIMARY KEY,failures INTEGER NOT NULL DEFAULT 0,first_failure INTEGER NOT NULL,last_failure INTEGER NOT NULL)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT,prenom TEXT NOT NULL,contact TEXT DEFAULT '',message TEXT NOT NULL,date_creation TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,lu INTEGER NOT NULL DEFAULT 0)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, prenom TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', telephone TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS public_request_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS unsubscribe_tokens (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS contact_optin_tokens (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, prenom TEXT NOT NULL, telephone TEXT NOT NULL DEFAULT '', expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS photo_trash (source TEXT NOT NULL CHECK(source IN ('gallery','published')), photo_key TEXT NOT NULL, metadata TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, source_message_id INTEGER, original_name TEXT, b2_file_id TEXT, trashed_at INTEGER NOT NULL, purge_started INTEGER, mutation TEXT NOT NULL, PRIMARY KEY(source,photo_key))",
    ),
    DB.prepare(
      "CREATE TABLE IF NOT EXISTS media_trash (kind TEXT NOT NULL CHECK(kind IN ('video','document')), source TEXT NOT NULL CHECK(source IN ('gallery','youtube','published')), media_key TEXT NOT NULL, metadata TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, source_message_id INTEGER, original_name TEXT, b2_file_id TEXT, trashed_at INTEGER NOT NULL, purge_started INTEGER, mutation TEXT NOT NULL, PRIMARY KEY(kind,source,media_key))",
    ),
    DB.prepare("CREATE INDEX IF NOT EXISTS idx_media_trash_message ON media_trash(source_message_id,original_name)"),
  ]);

  await ensureColumns(DB, "contacts", {
    // Registration and message-to-contact creation both write this field.
    // Unknown historic consent must remain unconfirmed, never inferred.
    consent: "INTEGER NOT NULL DEFAULT 0",
    approval_status: "TEXT NOT NULL DEFAULT 'approved'",
    nom: "TEXT NOT NULL DEFAULT ''",
    trashed_at: "INTEGER",
  });
  await DB.prepare("CREATE INDEX IF NOT EXISTS idx_contacts_trash ON contacts(trashed_at,id)").run();
  await DB.prepare(
    "CREATE TABLE IF NOT EXISTS published_attachments (id TEXT PRIMARY KEY, source_message_id INTEGER, original_name TEXT NOT NULL, media_type TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
  ).run();
  await DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_published_message ON published_attachments(source_message_id)",
  ).run();
  await ensureColumns(DB, "published_attachments", {
    date_media: "TEXT DEFAULT ''",
    credit: "TEXT DEFAULT ''",
    visible: "INTEGER NOT NULL DEFAULT 1",
    principale: "INTEGER NOT NULL DEFAULT 0",
  });
  await DB.prepare(
    "CREATE TABLE IF NOT EXISTS github_cleanup_queue (path TEXT PRIMARY KEY, sha TEXT NOT NULL, kind TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
  ).run();

  await ensureColumns(DB, "event_overrides", {
    time: "TEXT",
    place: "TEXT",
    lat: "REAL",
    lng: "REAL",
    comment: "TEXT DEFAULT ''",
    cancelled: "INTEGER NOT NULL DEFAULT 0",
    updated_at: "TEXT",
  });

  await ensureColumns(DB, "locations", {
    name: "TEXT",
    lat: "REAL",
    lng: "REAL",
    created_at: "TEXT",
  });

  await ensureColumns(DB, "messages", {
    prenom: "TEXT",
    contact: "TEXT DEFAULT ''",
    message: "TEXT",
    date_creation: "TEXT",
    lu: "INTEGER NOT NULL DEFAULT 0",
    attachment_file_id: "TEXT",
    attachment_name: "TEXT",
    attachment_type: "TEXT",
    attachment_size: "INTEGER",
    treated: "INTEGER NOT NULL DEFAULT 0",
    contact_id: "INTEGER",
    trashed_at: "INTEGER",
    purge_started: "INTEGER",
  });
  await DB.prepare("CREATE INDEX IF NOT EXISTS idx_messages_trash ON messages(trashed_at,id)").run();
}


const dbInitialization = new WeakMap();
function ensureInitialized(DB) {
  const existing = dbInitialization.get(DB);
  if (existing && (existing.expiresAt === 0 || existing.expiresAt > Date.now()))
    return existing.promise;
  const entry = { expiresAt: 0, promise: null };
  entry.promise = init(DB)
    .then(() => {
      entry.expiresAt = Date.now() + 300000;
    })
    .catch((error) => {
      if (dbInitialization.get(DB) === entry) dbInitialization.delete(DB);
      throw error;
    });
  dbInitialization.set(DB, entry);
  return entry.promise;
}

async function settings(DB) {
  const r = await DB.prepare("SELECT key,value FROM settings").all(),
    s = { ...DEFAULTS };

  for (const x of r.results || []) {
    try {
      s[x.key] = JSON.parse(x.value);
    } catch {
      s[x.key] = x.value;
    }
  }

  return s;
}


async function save(DB, k, v) {
  await DB.prepare(
    "INSERT INTO settings(key,value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP",
  )
    .bind(k, JSON.stringify(v))
    .run();
}


async function overrides(DB) {
  return (
    (
      await DB.prepare(
        "SELECT event_date,time,place,lat,lng,comment,cancelled FROM event_overrides ORDER BY event_date",
      ).all()
    ).results || []
  );
}


async function locations(DB) {
  return (
    (
      await DB.prepare(
        "SELECT id,name,lat,lng FROM locations WHERE lat IS NOT NULL AND lng IS NOT NULL ORDER BY id DESC",
      ).all()
    ).results || []
  );
}


async function messages(DB) {
  return (
    (
      await DB.prepare(
        "SELECT m.id,m.prenom,m.contact,m.contact_id,m.message,m.date_creation,m.lu,m.treated,m.attachment_file_id,m.attachment_name,m.attachment_type,m.attachment_size,"+CONTACT_TRASH_FLAG+",(SELECT COUNT(*) FROM published_attachments p WHERE p.source_message_id=m.id) AS published_count,(SELECT COUNT(*) FROM photo_trash t WHERE t.source='published' AND t.source_message_id=m.id) AS published_photo_trash_count,(SELECT COUNT(*) FROM media_trash t WHERE t.source='published' AND t.source_message_id=m.id) AS published_media_trash_count FROM messages m WHERE m.trashed_at IS NULL ORDER BY m.id DESC LIMIT 200",
      ).all()
    ).results || []
  );
}

export { DEFAULTS, ensureColumns, init, ensureInitialized, settings, save, overrides, locations, messages };
