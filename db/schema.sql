-- Noctorium accounts and listening history.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    email         TEXT        NOT NULL,
    -- Lower-cased copy of the address, so two people cannot register the same one in different cases.
    email_key     TEXT        NOT NULL UNIQUE,
    display_name  TEXT        NOT NULL,
    -- scrypt, stored as its own parameters plus salt plus hash. Never the password.
    password_hash TEXT        NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per listen. Totals are counted from these rather than kept as running sums, so a miscount can
-- always be recomputed and a wrong total can never drift permanently out of step with what happened.
CREATE TABLE IF NOT EXISTS plays (
    id           BIGSERIAL   PRIMARY KEY,
    user_id      BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- The player's own id for this listen. It makes a retry after a dropped reply harmless: the second
    -- attempt collides with the first and is discarded rather than counted twice.
    client_id    TEXT        NOT NULL,
    provider     TEXT        NOT NULL,
    track_id     TEXT        NOT NULL,
    title        TEXT        NOT NULL,
    artist       TEXT        NOT NULL,
    -- How much of the track was actually heard, which is what the hours are summed from.
    ms_played    BIGINT      NOT NULL CHECK (ms_played >= 0),
    played_at    TIMESTAMPTZ NOT NULL,
    recorded_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, client_id)
);

-- Counting a listener's plays, and their span, is the whole read path.
CREATE INDEX IF NOT EXISTS plays_user_played_at_idx ON plays (user_id, played_at DESC);
-- Distinct songs are counted over this pair, so let the index answer it.
CREATE INDEX IF NOT EXISTS plays_user_track_idx ON plays (user_id, provider, track_id);

-- Throttling for the endpoints anyone can reach without signing in first.
--
-- One row per bucket rather than one per attempt: a row-per-attempt table grows with the traffic it is
-- meant to be resisting, which hands an attacker a second way to hurt the database. This holds a count and
-- the moment its window opened, and rolls over in place.
CREATE TABLE IF NOT EXISTS auth_attempts (
    bucket            TEXT        PRIMARY KEY,
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    attempts          INTEGER     NOT NULL DEFAULT 0
);

-- Buckets nobody has touched in a long while can be swept without affecting anything live.
CREATE INDEX IF NOT EXISTS auth_attempts_window_idx ON auth_attempts (window_started_at);

-- Discord and Telegram linked to a Noctorium account, for the now-playing status the two RPC servers show
-- (noctorium-discord-rpc-server, noctorium-telegram-rpc-server). Those servers write these rows; the service
-- reads them to know whom to tell when somebody's music changes. Tokens and sessions are encrypted by the RPC
-- servers (AES-GCM, RPC_ENCRYPTION_KEY) before they reach this table.
CREATE TABLE IF NOT EXISTS discord_links (
    user_id            BIGINT      PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    discord_user_id    TEXT        NOT NULL,
    discord_name       TEXT        NOT NULL,
    access_token       TEXT        NOT NULL,
    refresh_token      TEXT        NOT NULL,
    token_expires_at   TIMESTAMPTZ NOT NULL,
    -- The headless session showing the status, while something plays; they last 20 minutes.
    session_token      TEXT,
    session_expires_at TIMESTAMPTZ,
    -- What is playing, so the session can be renewed before it lapses.
    playing            JSONB,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telegram_links (
    user_id          BIGINT      PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    telegram_user_id TEXT        NOT NULL,
    telegram_name    TEXT        NOT NULL,
    session          TEXT        NOT NULL,
    -- The bio the listener had before linking, put back whenever the music stops.
    original_bio     TEXT        NOT NULL DEFAULT '',
    shown_bio        TEXT,
    bio_changed_at   TIMESTAMPTZ,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Accounts made with Discord or Telegram have no password, and Telegram gives no email.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ALTER COLUMN email_key DROP NOT NULL;

-- The other ways to sign in to an account: one row per Discord or Telegram account linked to it. A
-- provider's account belongs to one Noctorium account only; linking it to a second is refused, never merged.
CREATE TABLE IF NOT EXISTS identities (
    provider         TEXT        NOT NULL,
    provider_user_id TEXT        NOT NULL,
    user_id          BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name             TEXT        NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS identities_user_idx ON identities (user_id);

-- Signing an app in from a browser: the app shows a code, the listener allows it at /device, and the app, which
-- holds the poll secret (only its hash is kept), collects its token. Ten minutes, then gone.
CREATE TABLE IF NOT EXISTS device_logins (
    code       TEXT        PRIMARY KEY,
    poll_hash  TEXT        NOT NULL UNIQUE,
    user_id    BIGINT      REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Signing in with Telegram in the Telegram app: the browser's code, which the bot marks with who confirmed it.
CREATE TABLE IF NOT EXISTS telegram_logins (
    code        TEXT        PRIMARY KEY,
    poll_hash   TEXT        NOT NULL UNIQUE,
    intent      TEXT        NOT NULL,
    next        TEXT        NOT NULL,
    telegram_id TEXT,
    name        TEXT,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Last.fm and ListenBrainz linked to the account: the session key or token sealed with AES-256-GCM, never plain.
CREATE TABLE IF NOT EXISTS scrobblers (
    user_id   BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    site      TEXT        NOT NULL,
    username  TEXT        NOT NULL,
    secret    TEXT        NOT NULL,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, site)
);

-- Two-step verification: an authenticator app (the TOTP secret, sealed), Telegram codes from the login bot, or both;
-- strict asks for both at every sign-in. Backup codes are kept as hashes and each works once.
CREATE TABLE IF NOT EXISTS two_factor (
    user_id        BIGINT      PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    totp_secret    TEXT,
    totp_pending   TEXT,
    telegram       BOOLEAN     NOT NULL DEFAULT false,
    strict         BOOLEAN     NOT NULL DEFAULT false,
    backup_codes   TEXT[]      NOT NULL DEFAULT '{}',
    setup_code     TEXT,
    setup_expires  TIMESTAMPTZ,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A sign-in waiting for its codes: the ticket's hash, what has been proved so far, a Telegram code if one was sent.
CREATE TABLE IF NOT EXISTS sign_in_challenges (
    id               TEXT        PRIMARY KEY,
    user_id          BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    next             TEXT        NOT NULL DEFAULT '/dashboard',
    done             TEXT[]      NOT NULL DEFAULT '{}',
    telegram_code    TEXT,
    telegram_expires TIMESTAMPTZ,
    attempts         INT         NOT NULL DEFAULT 0,
    expires_at       TIMESTAMPTZ NOT NULL
);

-- Signing other devices out: every token carries the account's epoch as `ver`, and one with an older epoch no longer
-- counts. Raised when the password or email changes.
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_epoch INT NOT NULL DEFAULT 0;

-- Profile pictures: a 256 px square image, served at /avatar/<avatar_key>. The key is random (nobody can walk through
-- user numbers to collect pictures) and changes with every new picture, so caches never show an old one.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_key TEXT;
CREATE TABLE IF NOT EXISTS avatars (
    user_id      BIGINT      PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    image        BYTEA       NOT NULL,
    content_type TEXT        NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The picture a Discord account had at its last sign-in or link, for "Use my Discord picture".
ALTER TABLE identities ADD COLUMN IF NOT EXISTS avatar TEXT;

-- People: a username of one's own, whether the account is private (public unless its owner says), and who follows whom.
-- Two people who follow each other are friends. An account made before usernames, or by anything that gives none, has
-- one made up for it, which its owner can change.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT DEFAULT 'listener_' || substr(md5(random()::text), 1, 8);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users (username);
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS follows (
    follower_id BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followed_id BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (follower_id, followed_id),
    CHECK (follower_id <> followed_id)
);
CREATE INDEX IF NOT EXISTS follows_followed_idx ON follows (followed_id);

-- What each listener is playing now. The stats service (Noctorium-Service) writes it, in the same database; it is
-- also made here so a profile can say it, and so a local database has it.
CREATE TABLE IF NOT EXISTS now_playing (
    user_id     BIGINT      PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    track       JSONB       NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Whether a profile shows what its owner is playing and played last. Who sees it follows the profile's privacy.
ALTER TABLE users ADD COLUMN IF NOT EXISTS share_listening BOOLEAN NOT NULL DEFAULT true;

-- Home's Jump back in, the same on every device signed in: the newest songs played, merged by when they were played.
CREATE TABLE IF NOT EXISTS recent_songs (
    user_id     BIGINT      PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    songs       JSONB       NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Whether friends see what this listener plays now, in their Friends row, and the room they are in. Off until switched
-- on; share_listening above is about the profile, which is another thing.
ALTER TABLE users ADD COLUMN IF NOT EXISTS friends_activity BOOLEAN NOT NULL DEFAULT false;
-- The Listen Together room the listener is in, for friends alone: beside the track, so nothing that shows a track shows it.
ALTER TABLE now_playing ADD COLUMN IF NOT EXISTS room TEXT;

-- An app's settings, for the account's other devices, once that is switched on. See src/lib/app-settings.ts.
CREATE TABLE IF NOT EXISTS app_settings (
    user_id     BIGINT      PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    settings    JSONB       NOT NULL,
    version     INT         NOT NULL DEFAULT 1,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
