const migrations = [
  // Migration 1: Core schema
  (db) => {
    db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        name TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE sites (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        domain TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        UNIQUE(user_id, domain)
      );

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        site_id INTEGER NOT NULL,
        visitor_id TEXT NOT NULL,
        started_at TEXT DEFAULT (datetime('now')),
        last_activity TEXT DEFAULT (datetime('now')),
        entry_page TEXT,
        exit_page TEXT,
        referrer TEXT,
        referrer_domain TEXT,
        utm_source TEXT,
        utm_medium TEXT,
        utm_campaign TEXT,
        utm_term TEXT,
        utm_content TEXT,
        country TEXT,
        city TEXT,
        continent TEXT,
        browser TEXT,
        browser_version TEXT,
        os TEXT,
        os_version TEXT,
        device_type TEXT,
        screen_width INTEGER,
        screen_height INTEGER,
        page_count INTEGER DEFAULT 1,
        is_bounce INTEGER DEFAULT 1,
        duration INTEGER DEFAULT 0,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE page_views (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        session_id TEXT NOT NULL,
        visitor_id TEXT NOT NULL,
        pathname TEXT NOT NULL,
        hostname TEXT,
        querystring TEXT,
        referrer TEXT,
        timestamp TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE conversions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        session_id TEXT,
        visitor_id TEXT,
        stripe_event_id TEXT UNIQUE,
        stripe_customer_id TEXT,
        stripe_customer_email TEXT,
        payment_intent_id TEXT,
        amount INTEGER NOT NULL,
        currency TEXT DEFAULT 'usd',
        status TEXT NOT NULL,
        utm_source TEXT,
        utm_medium TEXT,
        utm_campaign TEXT,
        referrer_domain TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE daily_stats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        visitors INTEGER DEFAULT 0,
        sessions INTEGER DEFAULT 0,
        page_views INTEGER DEFAULT 0,
        bounces INTEGER DEFAULT 0,
        avg_duration REAL DEFAULT 0,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        UNIQUE(site_id, date)
      );

      CREATE INDEX idx_sessions_site_started ON sessions(site_id, started_at);
      CREATE INDEX idx_sessions_visitor ON sessions(visitor_id);
      CREATE INDEX idx_sessions_referrer ON sessions(site_id, referrer_domain);
      CREATE INDEX idx_sessions_utm ON sessions(site_id, utm_source, utm_medium, utm_campaign);
      CREATE INDEX idx_sessions_country ON sessions(site_id, country);
      CREATE INDEX idx_sessions_browser ON sessions(site_id, browser);
      CREATE INDEX idx_sessions_os ON sessions(site_id, os);

      CREATE INDEX idx_page_views_site_time ON page_views(site_id, timestamp);
      CREATE INDEX idx_page_views_session ON page_views(session_id);
      CREATE INDEX idx_page_views_pathname ON page_views(site_id, pathname);

      CREATE INDEX idx_conversions_site ON conversions(site_id, created_at);
      CREATE INDEX idx_conversions_visitor ON conversions(visitor_id);
      CREATE INDEX idx_conversions_session ON conversions(session_id);

      CREATE INDEX idx_daily_stats_site_date ON daily_stats(site_id, date);
    `);
  },
  // Migration 2: Per-site Stripe keys
  (db) => {
    db.exec(`
      ALTER TABLE sites ADD COLUMN stripe_secret_key TEXT;
      ALTER TABLE sites ADD COLUMN stripe_webhook_secret TEXT;
    `);
  },
  // Migration 3: Index for realtime active users query
  (db) => {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_sessions_site_last_activity ON sessions(site_id, last_activity);
    `);
  },
  // Migration 4: Affiliate tracking
  (db) => {
    db.exec(`
      CREATE TABLE affiliates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        commission_rate REAL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        UNIQUE(site_id, slug)
      );

      CREATE TABLE affiliate_visits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        affiliate_id INTEGER NOT NULL,
        site_id INTEGER NOT NULL,
        visitor_id TEXT NOT NULL,
        session_id TEXT,
        landing_page TEXT,
        landed_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (affiliate_id) REFERENCES affiliates(id) ON DELETE CASCADE,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      ALTER TABLE conversions ADD COLUMN affiliate_id INTEGER REFERENCES affiliates(id);

      CREATE INDEX idx_affiliates_site ON affiliates(site_id);
      CREATE INDEX idx_affiliates_slug ON affiliates(site_id, slug);
      CREATE INDEX idx_affiliate_visits_affiliate ON affiliate_visits(affiliate_id);
      CREATE INDEX idx_affiliate_visits_site ON affiliate_visits(site_id, landed_at);
      CREATE INDEX idx_affiliate_visits_visitor ON affiliate_visits(visitor_id);
      CREATE INDEX idx_conversions_affiliate ON conversions(affiliate_id);
    `);
  },
  // Migration 5: Affiliate share tokens for public dashboards
  (db) => {
    db.exec(`
      ALTER TABLE affiliates ADD COLUMN share_token TEXT;
      CREATE UNIQUE INDEX idx_affiliates_share_token ON affiliates(share_token);
    `);
  },
  // Migration 6: Google Search Console integration
  (db) => {
    db.exec(`
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE gsc_connections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL UNIQUE,
        google_email TEXT,
        refresh_token TEXT NOT NULL,
        gsc_property TEXT,
        status TEXT DEFAULT 'pending',
        last_sync_at TEXT,
        last_error TEXT,
        connected_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE gsc_daily (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        query TEXT NOT NULL,
        page TEXT,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        ctr REAL DEFAULT 0,
        position REAL DEFAULT 0,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        UNIQUE(site_id, date, query, page)
      );

      CREATE TABLE gsc_trends (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        query TEXT NOT NULL,
        clicks_28d INTEGER DEFAULT 0,
        clicks_prev_28d INTEGER DEFAULT 0,
        delta_clicks INTEGER DEFAULT 0,
        impressions_28d INTEGER DEFAULT 0,
        impressions_prev_28d INTEGER DEFAULT 0,
        position_28d REAL DEFAULT 0,
        position_prev_28d REAL DEFAULT 0,
        delta_position REAL DEFAULT 0,
        ctr_28d REAL DEFAULT 0,
        status TEXT,
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        UNIQUE(site_id, query)
      );

      CREATE INDEX idx_gsc_daily_site_date ON gsc_daily(site_id, date);
      CREATE INDEX idx_gsc_daily_site_query ON gsc_daily(site_id, query);
      CREATE INDEX idx_gsc_trends_site_status ON gsc_trends(site_id, status);
    `);
  },
  // Migration 7: Move GSC OAuth to user-level; add per-site property links
  (db) => {
    db.exec(`
      DROP TABLE IF EXISTS gsc_connections;

      CREATE TABLE gsc_connections (
        user_id INTEGER PRIMARY KEY,
        google_email TEXT,
        refresh_token TEXT NOT NULL,
        connected_at TEXT DEFAULT (datetime('now')),
        last_error TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE gsc_site_links (
        site_id INTEGER PRIMARY KEY,
        gsc_property TEXT NOT NULL,
        status TEXT DEFAULT 'active',
        last_sync_at TEXT,
        last_error TEXT,
        linked_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );
    `);
  },
  // Migration 8: Separate page-level + totals tables (avoid anonymized-query undercount)
  (db) => {
    db.exec(`
      CREATE TABLE gsc_daily_pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        page TEXT NOT NULL,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        ctr REAL DEFAULT 0,
        position REAL DEFAULT 0,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        UNIQUE(site_id, date, page)
      );
      CREATE INDEX idx_gsc_pages_site_date ON gsc_daily_pages(site_id, date);

      CREATE TABLE gsc_daily_totals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        ctr REAL DEFAULT 0,
        position REAL DEFAULT 0,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        UNIQUE(site_id, date)
      );
      CREATE INDEX idx_gsc_totals_site_date ON gsc_daily_totals(site_id, date);
    `);
  },
  // Migration 9: Countries + devices breakdowns
  (db) => {
    db.exec(`
      CREATE TABLE gsc_daily_countries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        country TEXT NOT NULL,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        ctr REAL DEFAULT 0,
        position REAL DEFAULT 0,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        UNIQUE(site_id, date, country)
      );
      CREATE INDEX idx_gsc_countries_site_date ON gsc_daily_countries(site_id, date);

      CREATE TABLE gsc_daily_devices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        device TEXT NOT NULL,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        ctr REAL DEFAULT 0,
        position REAL DEFAULT 0,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        UNIQUE(site_id, date, device)
      );
      CREATE INDEX idx_gsc_devices_site_date ON gsc_daily_devices(site_id, date);
    `);
  },
  // Migration 10: Backup history
  (db) => {
    db.exec(`
      CREATE TABLE backup_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL,
        size_bytes INTEGER DEFAULT 0,
        storage_provider TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        started_at TEXT DEFAULT (datetime('now')),
        completed_at TEXT,
        error TEXT
      );
    `);
  },
  // Migration 11: Public sharing for sites
  (db) => {
    db.exec(`
      ALTER TABLE sites ADD COLUMN is_public INTEGER DEFAULT 0;
      ALTER TABLE sites ADD COLUMN public_slug TEXT;
      CREATE UNIQUE INDEX idx_sites_public_slug ON sites(public_slug);
    `);
  },
  // Migration 12: Custom event tracking
  // Mirrors d1/migrations/0002_events.sql so the SQLite (VPS/local) path and
  // the Cloudflare D1 path stay schema-identical.
  (db) => {
    db.exec(`
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        session_id TEXT NOT NULL,
        visitor_id TEXT NOT NULL,
        name TEXT NOT NULL,
        pathname TEXT,
        props TEXT,
        timestamp TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_events_site_time ON events(site_id, timestamp);
      CREATE INDEX idx_events_site_name ON events(site_id, name, timestamp);
      CREATE INDEX idx_events_session ON events(session_id);
      CREATE INDEX idx_events_visitor ON events(site_id, visitor_id);
    `);
  },
  // Migration 13: Track when a GSC sync started.
  // Without this, a run that dies mid-write leaves status='syncing' with no way
  // to tell "in flight" from "crashed 100 days ago", and the site is never
  // synced again. Mirrors d1/migrations/0003_gsc_sync_started.sql.
  (db) => {
    db.exec(`
      ALTER TABLE gsc_site_links ADD COLUMN sync_started_at TEXT;
      UPDATE gsc_site_links SET status = 'error',
        last_error = 'Interrupted sync reset by migration'
        WHERE status = 'syncing';
    `);
  },
  // Migration 14: Bing Webmaster. Mirrors d1/migrations/0004_bing.sql.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS bing_site_links (
        site_id INTEGER PRIMARY KEY,
        bing_url TEXT NOT NULL,
        status TEXT DEFAULT 'active',
        last_sync_at TEXT,
        last_error TEXT,
        sync_started_at TEXT,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS bing_daily (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        PRIMARY KEY (site_id, date)
      );
      CREATE TABLE IF NOT EXISTS bing_queries (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        query TEXT NOT NULL,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        avg_click_position REAL,
        avg_impression_position REAL,
        PRIMARY KEY (site_id, date, query)
      );
      CREATE TABLE IF NOT EXISTS bing_pages (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        page TEXT NOT NULL,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        avg_click_position REAL,
        avg_impression_position REAL,
        PRIMARY KEY (site_id, date, page)
      );
      CREATE TABLE IF NOT EXISTS bing_crawl (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        crawled_pages INTEGER DEFAULT 0,
        crawl_errors INTEGER DEFAULT 0,
        in_index INTEGER DEFAULT 0,
        in_links INTEGER DEFAULT 0,
        code_2xx INTEGER DEFAULT 0,
        code_4xx INTEGER DEFAULT 0,
        code_5xx INTEGER DEFAULT 0,
        blocked_robots INTEGER DEFAULT 0,
        PRIMARY KEY (site_id, date)
      );
      CREATE INDEX IF NOT EXISTS idx_bing_queries_site_date ON bing_queries(site_id, date);
      CREATE INDEX IF NOT EXISTS idx_bing_pages_site_date ON bing_pages(site_id, date);
    `);
  },
  // Migration 15: store the visitor IP Cloudflare sees. Mirrors d1/migrations/0005_session_ip.sql.
  (db) => {
    db.exec(`ALTER TABLE sessions ADD COLUMN ip TEXT;`);
  },
  // Migration 16: ISP, ASN, region, timezone. Mirrors d1/migrations/0006_session_network.sql.
  (db) => {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN region TEXT;
      ALTER TABLE sessions ADD COLUMN timezone TEXT;
      ALTER TABLE sessions ADD COLUMN isp TEXT;
      ALTER TABLE sessions ADD COLUMN asn TEXT;
    `);
  },
  // Migration 17: cached IP network details. Mirrors d1/migrations/0007_ip_details.sql.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ip_details (
        ip TEXT PRIMARY KEY,
        country TEXT,
        region TEXT,
        city TEXT,
        timezone TEXT,
        isp TEXT,
        org TEXT,
        asn TEXT,
        mobile INTEGER DEFAULT 0,
        proxy INTEGER DEFAULT 0,
        hosting INTEGER DEFAULT 0,
        looked_up_at TEXT DEFAULT (datetime('now'))
      );
    `);
  },
  // Migration 18: external-only reporting views. Mirrors d1/migrations/0008_exclude_internal_views.sql.
  // Keeps raw sessions/events/page_views; filters PK, smokesid1, localhost/127.0.0.1 referrers.
  (db) => {
    db.exec(`
      CREATE VIEW IF NOT EXISTS v_sessions_external AS
      SELECT *
      FROM sessions
      WHERE COALESCE(country, '') != 'PK'
        AND id != 'smokesid1'
        AND COALESCE(referrer, '') NOT LIKE '%127.0.0.1%'
        AND COALESCE(referrer, '') NOT LIKE '%localhost%'
        AND COALESCE(referrer_domain, '') NOT LIKE '%127.0.0.1%'
        AND COALESCE(referrer_domain, '') NOT LIKE '%localhost%';

      CREATE VIEW IF NOT EXISTS v_events_external AS
      SELECT e.*
      FROM events e
      INNER JOIN v_sessions_external s ON s.id = e.session_id;

      CREATE VIEW IF NOT EXISTS v_page_views_external AS
      SELECT pv.*
      FROM page_views pv
      INNER JOIN v_sessions_external s ON s.id = pv.session_id;
    `);
  },
  // Migration 19: also exclude smoketest% + 2026-10-05 browser smoke id. Mirrors 0009_exclude_smoke_session_ids.sql.
  (db) => {
    db.exec(`
      DROP VIEW IF EXISTS v_events_external;
      DROP VIEW IF EXISTS v_page_views_external;
      DROP VIEW IF EXISTS v_sessions_external;

      CREATE VIEW v_sessions_external AS
      SELECT *
      FROM sessions
      WHERE COALESCE(country, '') != 'PK'
        AND id != 'smokesid1'
        AND id != 'muutdr4n98011b6g3'
        AND id NOT LIKE 'smoketest%'
        AND COALESCE(referrer, '') NOT LIKE '%127.0.0.1%'
        AND COALESCE(referrer, '') NOT LIKE '%localhost%'
        AND COALESCE(referrer_domain, '') NOT LIKE '%127.0.0.1%'
        AND COALESCE(referrer_domain, '') NOT LIKE '%localhost%';

      CREATE VIEW v_events_external AS
      SELECT e.*
      FROM events e
      INNER JOIN v_sessions_external s ON s.id = e.session_id;

      CREATE VIEW v_page_views_external AS
      SELECT pv.*
      FROM page_views pv
      INNER JOIN v_sessions_external s ON s.id = pv.session_id;
    `);
  },
  // Migration 20: property kinds + read-only agent tokens. Mirrors d1/migrations/0010_kinds_agent_tokens.sql.
  (db) => {
    db.exec(`
      ALTER TABLE sites ADD COLUMN kind TEXT NOT NULL DEFAULT 'website';
      CREATE TABLE IF NOT EXISTS agent_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL,
        created_by INTEGER,
        created_at TEXT DEFAULT (datetime('now')),
        last_used_at TEXT,
        revoked_at TEXT,
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_agent_tokens_site ON agent_tokens(site_id);
    `);
  },
  // Migration 21: Google Analytics 4. Mirrors d1/migrations/0011_ga4.sql.
  (db) => {
    db.exec(`
        CREATE TABLE IF NOT EXISTS ga4_connections (
          user_id INTEGER PRIMARY KEY,
          google_email TEXT,
          refresh_token TEXT NOT NULL,
          connected_at TEXT DEFAULT (datetime('now')),
          last_error TEXT,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ga4_site_links (
          site_id INTEGER PRIMARY KEY,
          property_id TEXT NOT NULL,
          property_name TEXT,
          status TEXT DEFAULT 'active',
          last_sync_at TEXT,
          last_error TEXT,
          sync_started_at TEXT,
          linked_at TEXT DEFAULT (datetime('now')),
          FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ga4_daily (
          site_id INTEGER NOT NULL,
          date TEXT NOT NULL,
          sessions INTEGER DEFAULT 0,
          users INTEGER DEFAULT 0,
          new_users INTEGER DEFAULT 0,
          pageviews INTEGER DEFAULT 0,
          engaged_sessions INTEGER DEFAULT 0,
          avg_session_duration REAL DEFAULT 0,
          key_events REAL DEFAULT 0,
          PRIMARY KEY (site_id, date),
          FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ga4_daily_channels (
          site_id INTEGER NOT NULL,
          date TEXT NOT NULL,
          channel_group TEXT NOT NULL,
          source TEXT NOT NULL,
          medium TEXT NOT NULL,
          sessions INTEGER DEFAULT 0,
          users INTEGER DEFAULT 0,
          engaged_sessions INTEGER DEFAULT 0,
          key_events REAL DEFAULT 0,
          PRIMARY KEY (site_id, date, channel_group, source, medium),
          FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ga4_daily_pages (
          site_id INTEGER NOT NULL,
          date TEXT NOT NULL,
          page_path TEXT NOT NULL,
          pageviews INTEGER DEFAULT 0,
          users INTEGER DEFAULT 0,
          PRIMARY KEY (site_id, date, page_path),
          FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ga4_daily_landing_pages (
          site_id INTEGER NOT NULL,
          date TEXT NOT NULL,
          landing_page TEXT NOT NULL,
          sessions INTEGER DEFAULT 0,
          engaged_sessions INTEGER DEFAULT 0,
          key_events REAL DEFAULT 0,
          PRIMARY KEY (site_id, date, landing_page),
          FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_ga4_channels_site_date ON ga4_daily_channels(site_id, date);
        CREATE INDEX IF NOT EXISTS idx_ga4_pages_site_date ON ga4_daily_pages(site_id, date);
        CREATE INDEX IF NOT EXISTS idx_ga4_landing_site_date ON ga4_daily_landing_pages(site_id, date);
    `);
  },
  // Migration 22: outbound API limits per provider. Mirrors d1/migrations/0012_provider_limits.sql.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS provider_limits (
        provider TEXT PRIMARY KEY,
        day TEXT,
        calls INTEGER DEFAULT 0,
        cooldown_until TEXT,
        last_status INTEGER,
        last_error TEXT,
        updated_at TEXT DEFAULT (datetime('now'))
      );
    `);
  },
  // Migration 23: Cal.com short links and bookings. Mirrors d1/migrations/0013_cal.sql.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS cal_links (
        site_id INTEGER PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        target_url TEXT NOT NULL,
        webhook_secret TEXT NOT NULL,
        last_event_at TEXT,
        last_error TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS cal_bookings (
        uid TEXT PRIMARY KEY,
        site_id INTEGER NOT NULL,
        booking_id INTEGER,
        event_type TEXT,
        title TEXT,
        status TEXT NOT NULL,
        start_time TEXT,
        end_time TEXT,
        attendee_domain TEXT,
        rescheduled_from TEXT,
        session_id TEXT,
        visitor_id TEXT,
        utm_source TEXT,
        utm_medium TEXT,
        utm_campaign TEXT,
        referrer_domain TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_cal_bookings_site_created ON cal_bookings(site_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_cal_bookings_session ON cal_bookings(session_id);
    `);
  },
  // Migration 24: App Store Connect and Google Play. Mirrors d1/migrations/0014_app_stores.sql.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS app_links (
        site_id INTEGER PRIMARY KEY,
        store TEXT NOT NULL,
        app_ref TEXT NOT NULL,
        app_name TEXT,
        status TEXT DEFAULT 'active',
        last_sync_at TEXT,
        last_error TEXT,
        sync_started_at TEXT,
        linked_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS app_daily (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        installs INTEGER DEFAULT 0,
        redownloads INTEGER DEFAULT 0,
        updates INTEGER DEFAULT 0,
        uninstalls INTEGER DEFAULT 0,
        active_devices INTEGER,
        total_installs INTEGER,
        iap_units INTEGER DEFAULT 0,
        refunds INTEGER DEFAULT 0,
        rating_avg REAL,
        rating_count INTEGER,
        PRIMARY KEY (site_id, date),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS app_daily_countries (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        country TEXT NOT NULL,
        installs INTEGER DEFAULT 0,
        PRIMARY KEY (site_id, date, country),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS app_proceeds (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        currency TEXT NOT NULL,
        amount REAL DEFAULT 0,
        PRIMARY KEY (site_id, date, currency),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS app_reviews (
        store TEXT NOT NULL,
        review_id TEXT NOT NULL,
        site_id INTEGER NOT NULL,
        rating INTEGER,
        title TEXT,
        body TEXT,
        author TEXT,
        territory TEXT,
        app_version TEXT,
        created_at TEXT,
        PRIMARY KEY (store, review_id),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_app_reviews_site_created ON app_reviews(site_id, created_at);

      CREATE TABLE IF NOT EXISTS app_vitals (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        crash_rate REAL,
        anr_rate REAL,
        user_crash_rate REAL,
        user_anr_rate REAL,
        PRIMARY KEY (site_id, date),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );
    `);
  },
  // Migration 25: browser extensions, and several stores per product. Mirrors d1/migrations/0015_extension_stores.sql.
  (db) => {
    db.exec(`
      UPDATE sites SET kind = 'extension' WHERE kind = 'chrome_extension';

      CREATE TABLE app_links_v2 (
        site_id INTEGER NOT NULL,
        store TEXT NOT NULL,
        app_ref TEXT NOT NULL,
        app_name TEXT,
        status TEXT DEFAULT 'active',
        last_sync_at TEXT,
        last_error TEXT,
        sync_started_at TEXT,
        linked_at TEXT DEFAULT (datetime('now')),
        icon_url TEXT,
        PRIMARY KEY (site_id, store),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );
      INSERT INTO app_links_v2 (site_id, store, app_ref, app_name, status, last_sync_at, last_error, sync_started_at, linked_at)
        SELECT site_id, store, app_ref, app_name, status, last_sync_at, last_error, sync_started_at, linked_at FROM app_links;
      DROP TABLE app_links;
      ALTER TABLE app_links_v2 RENAME TO app_links;

      CREATE TABLE app_daily_v2 (
        site_id INTEGER NOT NULL,
        store TEXT NOT NULL,
        date TEXT NOT NULL,
        installs INTEGER DEFAULT 0,
        redownloads INTEGER DEFAULT 0,
        updates INTEGER DEFAULT 0,
        uninstalls INTEGER DEFAULT 0,
        active_devices INTEGER,
        total_installs INTEGER,
        iap_units INTEGER DEFAULT 0,
        refunds INTEGER DEFAULT 0,
        rating_avg REAL,
        rating_count INTEGER,
        PRIMARY KEY (site_id, store, date),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );
      INSERT INTO app_daily_v2 (site_id, store, date, installs, redownloads, updates, uninstalls, active_devices, total_installs, iap_units, refunds, rating_avg, rating_count)
        SELECT d.site_id, COALESCE((SELECT l.store FROM app_links l WHERE l.site_id = d.site_id LIMIT 1), 'app_store'), d.date,
               d.installs, d.redownloads, d.updates, d.uninstalls, d.active_devices, d.total_installs, d.iap_units, d.refunds, d.rating_avg, d.rating_count
        FROM app_daily d;
      DROP TABLE app_daily;
      ALTER TABLE app_daily_v2 RENAME TO app_daily;

      CREATE TABLE app_daily_countries_v2 (
        site_id INTEGER NOT NULL,
        store TEXT NOT NULL,
        date TEXT NOT NULL,
        country TEXT NOT NULL,
        installs INTEGER DEFAULT 0,
        PRIMARY KEY (site_id, store, date, country),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );
      INSERT INTO app_daily_countries_v2 (site_id, store, date, country, installs)
        SELECT c.site_id, COALESCE((SELECT l.store FROM app_links l WHERE l.site_id = c.site_id LIMIT 1), 'app_store'), c.date, c.country, c.installs
        FROM app_daily_countries c;
      DROP TABLE app_daily_countries;
      ALTER TABLE app_daily_countries_v2 RENAME TO app_daily_countries;

      CREATE TABLE app_proceeds_v2 (
        site_id INTEGER NOT NULL,
        store TEXT NOT NULL,
        date TEXT NOT NULL,
        currency TEXT NOT NULL,
        amount REAL DEFAULT 0,
        PRIMARY KEY (site_id, store, date, currency),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );
      INSERT INTO app_proceeds_v2 (site_id, store, date, currency, amount)
        SELECT p.site_id, COALESCE((SELECT l.store FROM app_links l WHERE l.site_id = p.site_id LIMIT 1), 'app_store'), p.date, p.currency, p.amount
        FROM app_proceeds p;
      DROP TABLE app_proceeds;
      ALTER TABLE app_proceeds_v2 RENAME TO app_proceeds;
    `);
  },
  // Migration 26: Growth (SEO, AEO, GEO). Mirrors d1/migrations/0016_growth.sql.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS search_updates (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        kind TEXT,
        begins_at TEXT NOT NULL,
        ends_at TEXT,
        url TEXT,
        updated_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS growth_settings (
        site_id INTEGER PRIMARY KEY,
        brand_terms TEXT,
        competitors TEXT,
        checks_at TEXT,
        links_at TEXT,
        pairs_at TEXT,
        last_error TEXT,
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS gsc_query_pages (
        site_id INTEGER NOT NULL,
        query TEXT NOT NULL,
        page TEXT NOT NULL,
        clicks INTEGER DEFAULT 0,
        impressions INTEGER DEFAULT 0,
        position REAL DEFAULT 0,
        start_date TEXT,
        end_date TEXT,
        PRIMARY KEY (site_id, query, page),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS index_status (
        site_id INTEGER NOT NULL,
        url TEXT NOT NULL,
        in_sitemap INTEGER DEFAULT 0,
        verdict TEXT,
        coverage_state TEXT,
        indexing_state TEXT,
        robots_state TEXT,
        fetch_state TEXT,
        google_canonical TEXT,
        user_canonical TEXT,
        last_crawl_at TEXT,
        inspected_at TEXT,
        error TEXT,
        first_seen_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (site_id, url),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS site_checks (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (site_id, date),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS backlinks (
        site_id INTEGER NOT NULL,
        source_url TEXT NOT NULL,
        target_url TEXT NOT NULL,
        source_domain TEXT NOT NULL,
        anchor TEXT,
        first_seen_at TEXT DEFAULT (datetime('now')),
        last_seen_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (site_id, source_url, target_url),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS authority_daily (
        site_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        referring_domains INTEGER,
        backlinks INTEGER,
        linked_pages INTEGER,
        page_rank REAL,
        opr_referring_domains INTEGER,
        domain_rating REAL,
        PRIMARY KEY (site_id, date),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS listings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        url TEXT,
        status TEXT DEFAULT 'todo',
        check_status TEXT,
        has_link INTEGER,
        nofollow INTEGER,
        checked_at TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_prompts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        prompt TEXT NOT NULL,
        active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS ai_answers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        prompt_id INTEGER NOT NULL,
        engine TEXT NOT NULL,
        date TEXT NOT NULL,
        mentioned INTEGER DEFAULT 0,
        cited INTEGER DEFAULT 0,
        rank INTEGER,
        competitors TEXT,
        citations TEXT,
        answer TEXT,
        error TEXT,
        UNIQUE (prompt_id, engine, date),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
        FOREIGN KEY (prompt_id) REFERENCES ai_prompts(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_ai_answers_site_date ON ai_answers(site_id, date);
      CREATE INDEX IF NOT EXISTS idx_listings_site ON listings(site_id);
    `);
  },
  // Migration 27: Checkup page (mirrors d1/migrations/0017_checkup.sql).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS checkup_snapshots (
        user_id INTEGER PRIMARY KEY,
        data TEXT NOT NULL,
        built_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS checkup_reviews (
        user_id INTEGER NOT NULL,
        item_key TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT,
        snooze_until TEXT,
        reviewed_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (user_id, item_key),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `);
  },
  // Migration 28: ASO (mirrors d1/migrations/0018_aso.sql).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS aso_settings (
        site_id INTEGER PRIMARY KEY,
        countries TEXT,
        listing_at TEXT,
        listing_error TEXT,
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS aso_keywords (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        keyword TEXT NOT NULL,
        active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now')),
        UNIQUE (site_id, keyword),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS aso_ranks (
        keyword_id INTEGER NOT NULL,
        country TEXT NOT NULL,
        date TEXT NOT NULL,
        web_rank INTEGER,
        web_checked_at TEXT,
        top TEXT,
        api_rank INTEGER,
        api_total INTEGER,
        api_checked_at TEXT,
        PRIMARY KEY (keyword_id, country, date),
        FOREIGN KEY (keyword_id) REFERENCES aso_keywords(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS aso_listing (
        site_id INTEGER NOT NULL,
        locale TEXT NOT NULL,
        name TEXT,
        subtitle TEXT,
        keywords TEXT,
        promotional_text TEXT,
        version TEXT,
        state TEXT,
        fetched_at TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (site_id, locale),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_aso_ranks_date ON aso_ranks(date);
    `);
  },
  // Migration 29: Reports and the fix list (mirrors d1/migrations/0019_reports.sql).
  (db) => {
    db.exec(`
      ALTER TABLE agent_tokens ADD COLUMN scopes TEXT NOT NULL DEFAULT 'read';
      CREATE TABLE IF NOT EXISTS reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        source TEXT NOT NULL,
        title TEXT NOT NULL,
        report_date TEXT NOT NULL,
        body_md TEXT NOT NULL,
        cost_usd REAL,
        external_ref TEXT,
        created_by TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        UNIQUE (site_id, external_ref),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS findings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        site_id INTEGER NOT NULL,
        finding_key TEXT NOT NULL,
        source TEXT NOT NULL,
        check_name TEXT,
        url TEXT,
        severity TEXT NOT NULL DEFAULT 'medium',
        detail TEXT,
        fix TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        status_note TEXT,
        status_by TEXT,
        status_at TEXT,
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        last_report_id INTEGER,
        UNIQUE (site_id, finding_key),
        FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS report_findings (
        report_id INTEGER NOT NULL,
        finding_id INTEGER NOT NULL,
        severity TEXT,
        reported_status TEXT,
        PRIMARY KEY (report_id, finding_id),
        FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE,
        FOREIGN KEY (finding_id) REFERENCES findings(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_reports_site_date ON reports(site_id, report_date);
      CREATE INDEX IF NOT EXISTS idx_findings_site_status ON findings(site_id, status);
      CREATE INDEX IF NOT EXISTS idx_report_findings_finding ON report_findings(finding_id);
    `);
  },
  // Migration 30: failed sign-in attempts, for brute-force limits
  // (mirrors d1/migrations/0020_login_attempts.sql).
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS login_attempts (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        window_start INTEGER NOT NULL,
        locked_until INTEGER,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_login_attempts_updated ON login_attempts(updated_at);
    `);
  },
];

export function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id INTEGER PRIMARY KEY,
      applied_at TEXT DEFAULT (datetime('now'))
    )
  `);

  const applied = db.prepare('SELECT id FROM _migrations ORDER BY id').all();
  const appliedIds = new Set(applied.map((r) => r.id));

  for (let i = 0; i < migrations.length; i++) {
    if (!appliedIds.has(i + 1)) {
      migrations[i](db);
      db.prepare('INSERT INTO _migrations (id) VALUES (?)').run(i + 1);
    }
  }
}
