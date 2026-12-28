// Frozen migration 0 → 1. Keep byte-equivalent to the checked SQL fixture.
export const schema = `-- Миграция 0 → 1. Внешний код включает foreign_keys и оборачивает файл
-- в BEGIN IMMEDIATE … COMMIT. Применяется только к пустой базе.
CREATE TABLE meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  collection_revision INTEGER NOT NULL CHECK (collection_revision >= 0),
  last_draft_seq INTEGER NOT NULL CHECK (last_draft_seq >= 0)
) STRICT;
INSERT INTO meta VALUES (1, 0, 0);

-- Корень удалённой ветки теряет связь с прежним родителем.
-- Его ID и путь сохраняются даже после окончательного удаления родителя.
CREATE TABLE trash_entries (
  id TEXT PRIMARY KEY CHECK (id <> ''),
  root_folder_id TEXT UNIQUE,
  root_note_id TEXT UNIQUE,
  old_parent_id TEXT,
  parent_path_json TEXT NOT NULL CHECK (
    json_valid(parent_path_json) AND json_type(parent_path_json) IS 'array'
  ),
  deleted_at_ms INTEGER NOT NULL,
  deleted_seq INTEGER NOT NULL UNIQUE CHECK (deleted_seq > 0),
  CHECK ((root_folder_id IS NULL) <> (root_note_id IS NULL)),
  FOREIGN KEY (root_folder_id, id) REFERENCES folders(id, scope)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (root_note_id, id) REFERENCES notes(id, scope)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX trash_old_parent ON trash_entries(old_parent_id);

-- scope = '' для коллекции, иначе ID одной записи корзины.
-- Родитель и потомок обязаны быть в одной области к моменту COMMIT.
CREATE TABLE folders (
  id TEXT PRIMARY KEY CHECK (id <> ''),
  parent_id TEXT CHECK (parent_id IS NOT id),
  title TEXT NOT NULL CHECK (title <> ''),
  name_key TEXT NOT NULL CHECK (name_key <> ''),
  search_title TEXT NOT NULL,
  tree_seq INTEGER NOT NULL UNIQUE CHECK (tree_seq > 0),
  trash_id TEXT REFERENCES trash_entries(id),
  scope TEXT GENERATED ALWAYS AS (coalesce(trash_id, '')) VIRTUAL,
  UNIQUE (id, scope),
  FOREIGN KEY (parent_id, scope) REFERENCES folders(id, scope)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE UNIQUE INDEX folder_names ON folders(coalesce(parent_id, ''), name_key)
  WHERE trash_id IS NULL;
CREATE INDEX folders_by_parent ON folders(parent_id, scope, tree_seq);
CREATE INDEX folders_by_trash ON folders(trash_id) WHERE trash_id IS NOT NULL;

-- Вставка от родителей к детям. При переносе идём от нового родителя вверх.
CREATE TRIGGER folder_parent_first BEFORE INSERT ON folders
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folders WHERE id = NEW.parent_id
)
BEGIN
  SELECT RAISE(ABORT, 'parent missing');
END;

CREATE TRIGGER folder_no_cycle BEFORE UPDATE OF parent_id ON folders
WHEN NEW.parent_id IS NOT NULL AND NEW.parent_id IS NOT OLD.parent_id
BEGIN
  SELECT RAISE(ABORT, 'parent missing') WHERE NOT EXISTS (
    SELECT 1 FROM folders WHERE id = NEW.parent_id
  );
  SELECT RAISE(ABORT, 'folder cycle') WHERE EXISTS (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.parent_id
      UNION
      SELECT f.parent_id FROM folders f JOIN ancestors a ON f.id = a.id
      WHERE f.parent_id IS NOT NULL
    )
    SELECT 1 FROM ancestors WHERE id = NEW.id
  );
END;

-- Полный разбор NoteDocument и построение производных полей выполняет ядро.
CREATE TABLE notes (
  id TEXT PRIMARY KEY CHECK (id <> ''),
  folder_id TEXT,
  revision INTEGER NOT NULL CHECK (revision > 0),
  title TEXT NOT NULL,
  search_title TEXT NOT NULL,
  tree_seq INTEGER NOT NULL UNIQUE CHECK (tree_seq > 0),
  card_seq INTEGER NOT NULL UNIQUE CHECK (card_seq > 0),
  trash_id TEXT REFERENCES trash_entries(id),
  scope TEXT GENERATED ALWAYS AS (coalesce(trash_id, '')) VIRTUAL,
  search_body TEXT NOT NULL,
  document_json TEXT NOT NULL CHECK (
    json_valid(document_json)
    AND json_type(document_json, '$.version') IS 'integer'
    AND json_extract(document_json, '$.version') IS 1
    AND coalesce(json_extract(document_json, '$.kind'), '') IN ('sheet', 'builder')
  ),
  UNIQUE (id, scope),
  FOREIGN KEY (folder_id, scope) REFERENCES folders(id, scope)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX notes_by_folder ON notes(folder_id, scope, tree_seq);
CREATE INDEX notes_by_trash ON notes(trash_id) WHERE trash_id IS NOT NULL;

-- Две связи не дают убрать ветку при черновике её исходной заметки
-- или при выборе этой ветки как будущего места сохранения.
CREATE TABLE drafts (
  target_id TEXT PRIMARY KEY CHECK (target_id <> ''),
  kind TEXT NOT NULL CHECK (kind IN ('edit', 'new', 'copy')),
  base_revision INTEGER,
  folder_id TEXT,
  title TEXT NOT NULL,
  edit_seq INTEGER NOT NULL CHECK (edit_seq > 0),
  saved_at_ms INTEGER NOT NULL,
  write_seq INTEGER NOT NULL UNIQUE CHECK (write_seq > 0),
  snapshot_json TEXT NOT NULL CHECK (
    json_valid(snapshot_json)
    AND json_type(snapshot_json, '$.version') IS 'integer'
    AND json_extract(snapshot_json, '$.version') IS 1
    AND json_type(snapshot_json, '$.document') IS 'object'
    AND json_type(snapshot_json, '$.document.version') IS 'integer'
    AND json_extract(snapshot_json, '$.document.version') IS 1
    AND coalesce(json_extract(snapshot_json, '$.document.kind'), '') IN ('sheet', 'builder')
    AND json_type(snapshot_json, '$.pendingNumbers') IS 'array'
  ),
  edit_id TEXT GENERATED ALWAYS AS (CASE WHEN kind = 'edit' THEN target_id END) VIRTUAL,
  active_scope TEXT GENERATED ALWAYS AS ('') VIRTUAL,
  CHECK (CASE WHEN kind = 'edit' THEN base_revision IS NOT NULL AND base_revision > 0
         ELSE base_revision IS NULL END),
  FOREIGN KEY (folder_id, active_scope) REFERENCES folders(id, scope)
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (edit_id, active_scope) REFERENCES notes(id, scope)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX drafts_by_folder ON drafts(folder_id);
CREATE INDEX drafts_by_source ON drafts(edit_id);

-- Временные метки только на добавляемых объектах. При отмене удаление
-- самого объекта убирает метку. При публикации удаляются только метки.
CREATE TABLE import_pending (
  attempt_id TEXT NOT NULL CHECK (attempt_id <> ''),
  folder_id TEXT UNIQUE REFERENCES folders(id) ON DELETE CASCADE,
  note_id TEXT UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
  CHECK ((folder_id IS NULL) <> (note_id IS NULL))
) STRICT;
CREATE INDEX pending_by_attempt ON import_pending(attempt_id);

CREATE VIEW active_folders AS
  SELECT f.* FROM folders f WHERE f.trash_id IS NULL AND NOT EXISTS (
    SELECT 1 FROM import_pending p WHERE p.folder_id = f.id
  );
CREATE VIEW active_notes AS
  SELECT n.* FROM notes n WHERE n.trash_id IS NULL AND NOT EXISTS (
    SELECT 1 FROM import_pending p WHERE p.note_id = n.id
  );

-- Проверяется и перед выдачей ID новой цели, пока ещё нет строки notes.
CREATE VIEW reserved_ids AS
  SELECT id FROM folders
  UNION ALL SELECT id FROM notes
  UNION ALL SELECT target_id FROM drafts
  UNION ALL SELECT old_parent_id FROM trash_entries WHERE old_parent_id IS NOT NULL;
CREATE TRIGGER folder_id_free BEFORE INSERT ON folders
WHEN EXISTS (SELECT 1 FROM reserved_ids WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'reserved id');
END;
CREATE TRIGGER note_id_free BEFORE INSERT ON notes
WHEN EXISTS (SELECT 1 FROM reserved_ids WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'reserved id');
END;
CREATE TRIGGER draft_target_valid BEFORE INSERT ON drafts
BEGIN
  SELECT RAISE(ABORT, 'stale draft') WHERE NEW.kind = 'edit' AND NOT EXISTS (
    SELECT 1 FROM active_notes WHERE id = NEW.target_id AND revision = NEW.base_revision
  );
  SELECT RAISE(ABORT, 'reserved id') WHERE NEW.kind <> 'edit'
    AND NOT EXISTS (SELECT 1 FROM drafts WHERE target_id = NEW.target_id AND kind = NEW.kind)
    AND EXISTS (SELECT 1 FROM reserved_ids WHERE id = NEW.target_id);
END;

PRAGMA user_version = 1;
`;
