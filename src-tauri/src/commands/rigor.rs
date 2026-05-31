// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use std::sync::Mutex;

static RIGOR_LEVEL: Mutex<String> = Mutex::new(String::new());

pub fn init_rigor() {
    let mut r = RIGOR_LEVEL.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    if r.is_empty() {
        *r = "balanced".to_string();
    }
}

#[tauri::command]
pub fn get_rigor_level() -> String {
    let mut r = RIGOR_LEVEL.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    if r.is_empty() {
        *r = "balanced".to_string();
    }
    r.clone()
}

#[tauri::command]
pub fn set_rigor_level(level: String) {
    let mut r = RIGOR_LEVEL.lock().unwrap_or_else(|e| {
        eprintln!("[MUTEX-POISON] {}:{}", file!(), line!());
        e.into_inner()
    });
    *r = level;
}
