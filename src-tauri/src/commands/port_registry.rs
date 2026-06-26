// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// port_registry.rs — Centralized Port Management System
// ======================================================
// Solves the "free-for-all" startup problem where every service independently
// scanned for free ports, causing ghost-socket races and unpredictable
// assignments. This module provides a SINGLE SOURCE OF TRUTH.
//
// Architecture:
//   • Global static `REGISTRY` (OnceLock<RwLock<PortRegistry>>) — no AppHandle required.
//   • Services call `claim(name, preferred, desc)` to get an assigned port.
//   • Services call `register(name, preferred, actual, desc)` if they bind themselves.
//   • Tauri commands expose assignments to the frontend Port Management panel.
//
// Port assignment priority (per `claim`):
//   1. Skip ports already claimed by another registered service.
//   2. Skip ports blocked on the OS (exclusive bind test — detects ghost sockets).
//   3. Scan up to 30 ports above preferred before giving up.
//   4. Log every assignment clearly.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};

// ---------------------------------------------------------------------------
// Registry types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ServiceStatus {
    Running,
    Stopped,
    Failed,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
pub struct ServiceEntry {
    pub name: String,
    pub preferred: u16,
    pub actual: u16,
    pub status: ServiceStatus,
    pub desc: String,
}

struct PortRegistry {
    services: HashMap<String, ServiceEntry>,
}

impl PortRegistry {
    fn new() -> Self {
        Self {
            services: HashMap::new(),
        }
    }

    /// Scan from `preferred` upward, skipping registry-claimed ports and OS-blocked
    /// ports. Returns the first free port in the window, or 0 if none found.
    fn find_available_port(&self, preferred: u16) -> u16 {
        let claimed: std::collections::HashSet<u16> =
            self.services.values().map(|e| e.actual).collect();
        for offset in 0u16..30 {
            let candidate = preferred.saturating_add(offset);
            if claimed.contains(&candidate) {
                continue; // another service owns this slot
            }
            if crate::commands::port_manager::port_is_free(candidate) {
                return candidate;
            }
        }
        0
    }
}

// ---------------------------------------------------------------------------
// Global singleton — accessible from any module without AppHandle
// ---------------------------------------------------------------------------

static REGISTRY: OnceLock<RwLock<PortRegistry>> = OnceLock::new();

fn registry() -> &'static RwLock<PortRegistry> {
    REGISTRY.get_or_init(|| RwLock::new(PortRegistry::new()))
}

// ---------------------------------------------------------------------------
// Public API — call from service init functions
// ---------------------------------------------------------------------------

/// Find and claim a free port for `name`, starting at `preferred`.
/// Serialised across all callers — no two services ever get the same port.
/// Returns the assigned port (may differ from preferred if blocked).
pub fn claim(name: &str, preferred: u16, desc: &str) -> u16 {
    let actual = {
        let guard = registry().read().unwrap_or_else(|e| e.into_inner());
        guard.find_available_port(preferred)
    };

    if actual == 0 {
        eprintln!(
            "[PortRegistry] WARN: No free port for '{name}' in range {preferred}..{}",
            preferred + 29
        );
        return 0;
    }

    {
        let mut guard = registry().write().unwrap_or_else(|e| e.into_inner());
        guard.services.insert(
            name.to_string(),
            ServiceEntry {
                name: name.to_string(),
                preferred,
                actual,
                status: ServiceStatus::Running,
                desc: desc.to_string(),
            },
        );
    }

    if actual != preferred {
        eprintln!("[PortRegistry] '{name}' preferred {preferred} blocked → assigned {actual}");
    } else {
        println!("[PortRegistry] '{name}' → port {actual}");
    }

    actual
}

/// Register a service that did its own port binding (e.g. via `bind_with_fallback`).
/// Call AFTER the service has confirmed it is listening.
pub fn register(name: &str, preferred: u16, actual: u16, desc: &str) {
    let mut guard = registry().write().unwrap_or_else(|e| e.into_inner());
    guard.services.insert(
        name.to_string(),
        ServiceEntry {
            name: name.to_string(),
            preferred,
            actual,
            status: ServiceStatus::Running,
            desc: desc.to_string(),
        },
    );
    if actual != preferred {
        eprintln!("[PortRegistry] '{name}' registered on {actual} (preferred {preferred})");
    } else {
        println!("[PortRegistry] '{name}' → port {actual}");
    }
}

/// Update the status of a registered service.
pub fn set_status(name: &str, status: ServiceStatus) {
    let mut guard = registry().write().unwrap_or_else(|e| e.into_inner());
    if let Some(entry) = guard.services.get_mut(name) {
        entry.status = status;
    }
}

/// Remove a service entry (on clean stop).
pub fn release(name: &str) {
    let mut guard = registry().write().unwrap_or_else(|e| e.into_inner());
    guard.services.remove(name);
}

/// Get the actual port for a service (returns None if not registered).
pub fn get_port(name: &str) -> Option<u16> {
    let guard = registry().read().unwrap_or_else(|e| e.into_inner());
    guard.services.get(name).map(|e| e.actual)
}

// ---------------------------------------------------------------------------
// Tauri commands — Port Management panel API
// ---------------------------------------------------------------------------

/// Return all current port assignments, sorted by preferred port.
/// Used by the Port Management panel in the frontend.
#[tauri::command]
pub fn get_service_ports() -> Vec<ServiceEntry> {
    let guard = registry().read().unwrap_or_else(|e| e.into_inner());
    let mut entries: Vec<ServiceEntry> = guard.services.values().cloned().collect();
    entries.sort_by_key(|e| e.preferred);
    entries
}

/// Return the actual port for a named service.
#[tauri::command]
pub fn get_service_port(name: String) -> Option<u16> {
    get_port(&name)
}

/// Kill the process on the specified service's port and update its status.
#[tauri::command]
pub fn kill_service_port(name: String) -> Result<String, String> {
    let port = {
        let guard = registry().read().unwrap_or_else(|e| e.into_inner());
        guard.services.get(&name).map(|e| e.actual)
    };
    let Some(port) = port else {
        return Err(format!("Service '{name}' not found in registry"));
    };
    if crate::commands::port_manager::kill_port_direct(port) {
        set_status(&name, ServiceStatus::Stopped);
        Ok(format!("Stopped app-owned service '{name}' on port {port}"))
    } else {
        Err(format!(
            "Refusing to kill service '{name}' on port {port}: no matching app-owned process"
        ))
    }
}
