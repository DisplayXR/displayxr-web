CREATE TABLE IF NOT EXISTS active_browsers (
  day      TEXT    NOT NULL, -- UTC, YYYY-MM-DD
  country  TEXT    NOT NULL, -- two letters, XX = unknown
  platform TEXT    NOT NULL, -- windows | mac | linux | android
  n        INTEGER NOT NULL,
  PRIMARY KEY (day, country, platform)
) WITHOUT ROWID;
