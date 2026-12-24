-- A tool is in a bag, or on its own in a house and room. In a bag, house and room are empty here and come from the bag.
CREATE TABLE bags (
  id         TEXT PRIMARY KEY,          -- the code on the label, e.g. P2EZYY. No tool has the same one.
  name       TEXT NOT NULL,
  house      TEXT NOT NULL DEFAULT '',
  room       TEXT NOT NULL DEFAULT '',
  labeled    INTEGER NOT NULL DEFAULT 0, -- 1 once its sticker was printed
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE tools (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  icon       TEXT NOT NULL DEFAULT '',  -- a key of TOOL_ICONS in public/tool-icons.js. Empty: picked from the name.
  notes      TEXT NOT NULL DEFAULT '',
  bag_id     TEXT REFERENCES bags(id) ON DELETE SET NULL,
  house      TEXT NOT NULL DEFAULT '',
  room       TEXT NOT NULL DEFAULT '',
  labeled    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX tools_bag ON tools(bag_id);

CREATE TABLE tool_tags (
  tool_id TEXT NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  tag     TEXT NOT NULL,                 -- lowercase, e.g. "cordless"
  PRIMARY KEY (tool_id, tag)
);

-- owner_id in photos and activity is the code of a tool or a bag. The Worker deletes the rows with their owner.
CREATE TABLE photos (
  key        TEXT PRIMARY KEY,           -- R2 object key
  owner_id   TEXT NOT NULL,
  embedding  TEXT,                       -- a tool photo's fingerprint: base64 of little-endian float32 values. NULL until computed.
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX photos_owner ON photos(owner_id, created_at);

CREATE TABLE activity (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   TEXT NOT NULL,
  kind       TEXT NOT NULL,              -- added, name, place, tags, notes, tool or photo
  text       TEXT NOT NULL,              -- as shown, e.g. "Put in Blue tote"
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX activity_owner ON activity(owner_id, created_at);

-- The houses and rooms to pick from.
CREATE TABLE choices (
  kind TEXT NOT NULL,                    -- house or room
  name TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (kind, name)
);
CREATE TABLE colors (
  kind  TEXT NOT NULL,                   -- house, room or tag
  name  TEXT NOT NULL COLLATE NOCASE,
  color TEXT NOT NULL,                   -- a palette name, see COLORS in src/worker.js
  PRIMARY KEY (kind, name)
);
INSERT INTO choices (kind, name) VALUES ('house', 'House 1'), ('house', 'House 2'), ('room', 'Garage'), ('room', 'Basement');
INSERT INTO colors (kind, name, color) VALUES ('house', 'House 1', 'blue'), ('house', 'House 2', 'green'), ('room', 'Garage', 'purple'), ('room', 'Basement', 'teal');
