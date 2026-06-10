use crate::AppState;
use chrono::Utc;
use notify::{RecursiveMode, Watcher};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tauri::State;
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Serialize, Deserialize, Clone, sqlx::FromRow)]
pub struct RepoSymbol {
    pub id: String,
    pub file_path: String,
    pub symbol_type: String,
    pub symbol_name: String,
    pub line_number: i64,
    pub last_indexed: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct IndexStatus {
    pub is_indexing: bool,
    pub files_indexed: usize,
    pub total_symbols: usize,
}

lazy_static::lazy_static! {
    static ref IS_INDEXING: AtomicBool = AtomicBool::new(false);
    static ref FILES_INDEXED: AtomicUsize = AtomicUsize::new(0);
    static ref TOTAL_SYMBOLS: AtomicUsize = AtomicUsize::new(0);
    static ref WATCHER_RUNNING: AtomicBool = AtomicBool::new(false);
}

/// Called from lib.rs startup — does not need a Tauri State, just a pool ref.
pub async fn run_index_repo_background(root_path: String, pool: SqlitePool) -> Result<(), String> {
    if IS_INDEXING.load(Ordering::SeqCst) {
        return Ok(());
    }
    IS_INDEXING.store(true, Ordering::SeqCst);
    FILES_INDEXED.store(0, Ordering::SeqCst);
    TOTAL_SYMBOLS.store(0, Ordering::SeqCst);
    let root = root_path.clone();
    tokio::spawn(async move {
        let _ = sqlx::query("DELETE FROM repo_symbols").execute(&pool).await;
        let _ = sqlx::query("DELETE FROM repo_files").execute(&pool).await;
        let walker = WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_map(|e| e.ok());
        for entry in walker {
            let path = entry.path();
            if path.is_file() {
                let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
                let file_path_str = path.to_string_lossy().to_string();
                if file_path_str.contains("node_modules")
                    || file_path_str.contains("target")
                    || file_path_str.contains(".git")
                {
                    continue;
                }
                if ext == "rs" || ext == "ts" || ext == "tsx" {
                    let file_type = if ext == "rs" {
                        "rust"
                    } else if ext == "tsx" {
                        "tsx"
                    } else {
                        "typescript"
                    };
                    let _ = insert_repo_file(
                        &pool,
                        &file_path_str,
                        file_type,
                        entry.metadata().map(|m| m.len()).unwrap_or(0),
                    )
                    .await;
                    if let Err(e) = index_file(path, &pool).await {
                        eprintln!("Failed to index {}: {}", file_path_str, e);
                    }
                    FILES_INDEXED.fetch_add(1, Ordering::SeqCst);
                } else if ext == "sql" && file_path_str.contains("migrations") {
                    let filename = path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string();
                    let _ = insert_repo_file(
                        &pool,
                        &file_path_str,
                        "sql_migration",
                        entry.metadata().map(|m| m.len()).unwrap_or(0),
                    )
                    .await;
                    let _ = insert_symbol(&pool, &file_path_str, "migration", &filename, 1).await;
                }
            }
        }
        if !WATCHER_RUNNING.load(Ordering::SeqCst) {
            WATCHER_RUNNING.store(true, Ordering::SeqCst);
            start_watcher(root, pool.clone());
        }
        IS_INDEXING.store(false, Ordering::SeqCst);
    });
    Ok(())
}

#[tauri::command]
pub async fn index_repo(root_path: String, state: State<'_, AppState>) -> Result<(), String> {
    if IS_INDEXING.load(Ordering::SeqCst) {
        return Ok(());
    }

    IS_INDEXING.store(true, Ordering::SeqCst);
    FILES_INDEXED.store(0, Ordering::SeqCst);
    TOTAL_SYMBOLS.store(0, Ordering::SeqCst);

    let pool = state.pool.clone();
    let root = root_path.clone();

    tokio::spawn(async move {
        // Clear old index
        let _ = sqlx::query("DELETE FROM repo_symbols").execute(&pool).await;
        let _ = sqlx::query("DELETE FROM repo_files").execute(&pool).await;

        let walker = WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_map(|e| e.ok());
        for entry in walker {
            let path = entry.path();
            if path.is_file() {
                let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
                let file_path_str = path.to_string_lossy().to_string();

                // Exclude node_modules, target, etc.
                if file_path_str.contains("node_modules")
                    || file_path_str.contains("target")
                    || file_path_str.contains(".git")
                {
                    continue;
                }

                if ext == "rs" || ext == "ts" || ext == "tsx" {
                    let file_type = if ext == "rs" {
                        "rust"
                    } else if ext == "tsx" {
                        "tsx"
                    } else {
                        "typescript"
                    };
                    let _ = insert_repo_file(
                        &pool,
                        &file_path_str,
                        file_type,
                        entry.metadata().map(|m| m.len()).unwrap_or(0),
                    )
                    .await;
                    if let Err(e) = index_file(path, &pool).await {
                        eprintln!("Failed to index {}: {}", file_path_str, e);
                    }
                    FILES_INDEXED.fetch_add(1, Ordering::SeqCst);
                } else if ext == "sql" && file_path_str.contains("migrations") {
                    // Migrations
                    let filename = path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string();
                    let _ = insert_repo_file(
                        &pool,
                        &file_path_str,
                        "sql_migration",
                        entry.metadata().map(|m| m.len()).unwrap_or(0),
                    )
                    .await;
                    let _ = insert_symbol(&pool, &file_path_str, "migration", &filename, 1).await;
                }
            }
        }

        // Start watcher if not running
        if !WATCHER_RUNNING.load(Ordering::SeqCst) {
            WATCHER_RUNNING.store(true, Ordering::SeqCst);
            start_watcher(root, pool.clone());
        }

        IS_INDEXING.store(false, Ordering::SeqCst);
    });

    Ok(())
}

fn start_watcher(root: String, pool: SqlitePool) {
    // AUDIT-MED-028: Capture the existing Tauri/Tokio runtime handle BEFORE spawning the OS
    // thread. The previous code created a new `tokio::runtime::Runtime` inside the thread —
    // one per `start_watcher` call (audit over-stated it as one per event, but even one new
    // runtime is wasteful: ~1ms + thread-pool allocation). Using `Handle::current()` reuses
    // the app's existing runtime and allows DB tasks to run concurrently rather than sequentially.
    let handle = tokio::runtime::Handle::current();
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut watcher = match notify::recommended_watcher(tx) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("[repo_index] Failed to create watcher: {e}");
                return;
            }
        };
        if let Err(e) = watcher.watch(Path::new(&root), RecursiveMode::Recursive) {
            eprintln!("[repo_index] Failed to watch path {root}: {e}");
            return;
        }

        for res in rx {
            match res {
                Ok(event) => {
                    let is_relevant = matches!(
                        event.kind,
                        notify::EventKind::Modify(_)
                            | notify::EventKind::Create(_)
                            | notify::EventKind::Remove(_)
                    );
                    if is_relevant {
                        for path in event.paths {
                            let path_str = path.to_string_lossy().to_string();
                            if path_str.contains("node_modules")
                                || path_str.contains("target")
                                || path_str.contains(".git")
                            {
                                continue;
                            }
                            let ext = path
                                .extension()
                                .and_then(|s| s.to_str())
                                .unwrap_or("")
                                .to_owned();
                            let pool2 = pool.clone();
                            let path_str2 = path_str.clone();
                            if ext == "rs" || ext == "ts" || ext == "tsx" {
                                if matches!(event.kind, notify::EventKind::Remove(_)) {
                                    // AUDIT-MED-028: Spawn on the shared runtime (concurrent, non-blocking)
                                    // instead of rt.block_on() (sequential, blocks the watcher thread).
                                    let _ = handle.spawn(async move {
                                        let _ = sqlx::query(
                                            "DELETE FROM repo_symbols WHERE file_path = ?",
                                        )
                                        .bind(&path_str2)
                                        .execute(&pool2)
                                        .await;
                                        let _ = sqlx::query(
                                            "DELETE FROM repo_files WHERE file_path = ?",
                                        )
                                        .bind(&path_str2)
                                        .execute(&pool2)
                                        .await;
                                    });
                                } else {
                                    let _ = handle.spawn(async move {
                                        let _ = sqlx::query(
                                            "DELETE FROM repo_symbols WHERE file_path = ?",
                                        )
                                        .bind(&path_str2)
                                        .execute(&pool2)
                                        .await;
                                        let file_type = if ext == "rs" {
                                            "rust"
                                        } else if ext == "tsx" {
                                            "tsx"
                                        } else {
                                            "typescript"
                                        };
                                        let size = std::fs::metadata(&path_str2)
                                            .map(|m| m.len())
                                            .unwrap_or(0);
                                        let _ =
                                            insert_repo_file(&pool2, &path_str2, file_type, size)
                                                .await;
                                        let _ = index_file(Path::new(&path_str2), &pool2).await;
                                    });
                                }
                            }
                        }
                    }
                }
                Err(e) => println!("watch error: {:?}", e),
            }
        }
    });
}

async fn index_file(path: &Path, pool: &SqlitePool) -> Result<(), String> {
    let content = read_indexable_text(path)?;
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    let file_path = path.to_string_lossy().to_string();

    if ext == "rs" {
        let mut parser = tree_sitter::Parser::new();
        parser
            .set_language(&tree_sitter_rust::LANGUAGE.into())
            .map_err(|e| format!("Parser init: {e}"))?;
        let tree = parser
            .parse(&content, None)
            .ok_or_else(|| "tree-sitter parse returned None".to_string())?;

        // Regex for tauri::command (tree-sitter can do this but regex is faster for specifically #[tauri::command])
        let re = Regex::new(r"#\[tauri::command\]\s*(?:pub\s+)?(?:async\s+)?fn\s+([a-zA-Z0-9_]+)")
            .expect("invalid regex literal");
        for (line_idx, line) in content.lines().enumerate() {
            if let Some(caps) = re.captures(line) {
                if let Some(name) = caps.get(1) {
                    insert_symbol(
                        pool,
                        &file_path,
                        "tauri_command",
                        name.as_str(),
                        (line_idx + 1) as i64,
                    )
                    .await?;
                }
            }
        }

        // We could extract other function names here via tree-sitter cursor, simplistic approach for now
        let mut cursor = tree.walk();
        let mut reached_root = false;
        while !reached_root {
            let node = cursor.node();
            if node.kind() == "function_item" {
                if let Some(name_node) = node.child_by_field_name("name") {
                    if let Ok(name) = name_node.utf8_text(content.as_bytes()) {
                        insert_symbol(
                            pool,
                            &file_path,
                            "function",
                            name,
                            (name_node.start_position().row + 1) as i64,
                        )
                        .await?;
                    }
                }
            } else if node.kind() == "use_declaration" {
                // Approximate import
                insert_symbol(
                    pool,
                    &file_path,
                    "import",
                    "import_stmt",
                    (node.start_position().row + 1) as i64,
                )
                .await?;
            }

            if cursor.goto_first_child() {
                continue;
            }
            if cursor.goto_next_sibling() {
                continue;
            }
            loop {
                if !cursor.goto_parent() {
                    reached_root = true;
                    break;
                }
                if cursor.goto_next_sibling() {
                    break;
                }
            }
        }
    } else if ext == "ts" || ext == "tsx" {
        let mut parser = tree_sitter::Parser::new();
        parser
            .set_language(&tree_sitter_typescript::LANGUAGE_TSX.into())
            .map_err(|e| format!("Parser init: {e}"))?;
        let tree = parser
            .parse(&content, None)
            .ok_or_else(|| "tree-sitter parse returned None".to_string())?;

        let mut cursor = tree.walk();
        let mut reached_root = false;
        while !reached_root {
            let node = cursor.node();
            if node.kind() == "function_declaration" || node.kind() == "arrow_function" {
                if let Some(name_node) = node.child_by_field_name("name") {
                    if let Ok(name) = name_node.utf8_text(content.as_bytes()) {
                        let sym_type = if name.chars().next().map_or(false, |c| c.is_uppercase())
                            && ext == "tsx"
                        {
                            "jsx_component"
                        } else {
                            "function"
                        };
                        insert_symbol(
                            pool,
                            &file_path,
                            sym_type,
                            name,
                            (name_node.start_position().row + 1) as i64,
                        )
                        .await?;
                    }
                }
            } else if node.kind() == "import_statement" {
                if let Some(source_node) = node.child_by_field_name("source") {
                    if let Ok(src) = source_node.utf8_text(content.as_bytes()) {
                        insert_symbol(
                            pool,
                            &file_path,
                            "import",
                            src.trim_matches('"').trim_matches('\''),
                            (node.start_position().row + 1) as i64,
                        )
                        .await?;
                    }
                }
            }

            if cursor.goto_first_child() {
                continue;
            }
            if cursor.goto_next_sibling() {
                continue;
            }
            loop {
                if !cursor.goto_parent() {
                    reached_root = true;
                    break;
                }
                if cursor.goto_next_sibling() {
                    break;
                }
            }
        }
    }

    Ok(())
}

fn read_indexable_text(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;

    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Ok(String::from_utf8_lossy(&bytes[3..]).into_owned());
    }

    if bytes.starts_with(&[0xFF, 0xFE]) {
        return decode_utf16_bytes(&bytes[2..], true);
    }

    if bytes.starts_with(&[0xFE, 0xFF]) {
        return decode_utf16_bytes(&bytes[2..], false);
    }

    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn decode_utf16_bytes(bytes: &[u8], little_endian: bool) -> Result<String, String> {
    let chunks = bytes.chunks_exact(2);
    if !chunks.remainder().is_empty() {
        return Err("UTF-16 file has an odd byte length".to_string());
    }

    let units = chunks.map(|pair| {
        if little_endian {
            u16::from_le_bytes([pair[0], pair[1]])
        } else {
            u16::from_be_bytes([pair[0], pair[1]])
        }
    });

    Ok(char::decode_utf16(units)
        .map(|r| r.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect())
}

async fn insert_repo_file(
    pool: &SqlitePool,
    file_path: &str,
    file_type: &str,
    size: u64,
) -> Result<(), String> {
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT OR REPLACE INTO repo_files (id, file_path, file_type, relative_path, file_size, last_indexed)
         VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(file_path)
    .bind(file_type)
    .bind(file_path)
    .bind(size as i64)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn insert_symbol(
    pool: &SqlitePool,
    path: &str,
    sym_type: &str,
    name: &str,
    line: i64,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO repo_symbols (id, file_path, symbol_type, symbol_name, line_number, last_indexed) 
         VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(Uuid::new_v4().to_string())
    .bind(path)
    .bind(sym_type)
    .bind(name)
    .bind(line)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    TOTAL_SYMBOLS.fetch_add(1, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn query_repo_symbols(
    query: String,
    symbol_type: Option<String>,
    _state: State<'_, AppState>,
) -> Result<Vec<RepoSymbol>, String> {
    let mut sql = "SELECT * FROM repo_symbols WHERE symbol_name LIKE ?".to_string();
    if symbol_type.is_some() {
        sql.push_str(" AND symbol_type = ?");
    }
    sql.push_str(" LIMIT 100");

    let query_val = format!("%{}%", query);

    let rows = if let Some(ref st) = symbol_type {
        sqlx::query_as::<_, RepoSymbol>(&sql)
            .bind(&query_val)
            .bind(st)
            .fetch_all(&*_state.pool)
            .await
    } else {
        sqlx::query_as::<_, RepoSymbol>(&sql)
            .bind(&query_val)
            .fetch_all(&*_state.pool)
            .await
    };

    let rows = rows.map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn get_index_status() -> Result<IndexStatus, String> {
    Ok(IndexStatus {
        is_indexing: IS_INDEXING.load(Ordering::SeqCst),
        files_indexed: FILES_INDEXED.load(Ordering::SeqCst),
        total_symbols: TOTAL_SYMBOLS.load(Ordering::SeqCst),
    })
}
