// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! more-ai — More AI by Trier OS CLI Binary
//! ==========================================
//! The `more-ai` command-line tool. Connects to the local More AI app via
//! WebSocket on port 7876 and routes commands through the CLI Bus.
//!
//! Usage:
//!   more-ai status
//!   more-ai roster
//!   more-ai mode get
//!   more-ai mode set trusted
//!   more-ai send @more-ai/ide compile_workspace
//!   more-ai send @more-ai/swarm run --task "write unit tests for main.rs"
//!   more-ai audit verify
//!   more-ai auth show
//!   more-ai auth rotate
//!   more-ai ping
//!
//! Configuration:
//!   Auth token: read from ~/.more_ai/cli_token (written by the app on setup)
//!   WS endpoint: ws://127.0.0.1:7876 (always localhost only)
//!
//! Exit codes:
//!   0 — success
//!   1 — connection error (app not running?)
//!   2 — auth failure
//!   3 — command error (governance block, bad target, etc.)

use std::collections::HashMap;
use std::env;
use std::path::PathBuf;
use std::process;

// ─── Token helpers ────────────────────────────────────────────────────────────

fn token_file_path() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".more_ai").join("cli_token")
}

fn read_token() -> Option<String> {
    std::fs::read_to_string(token_file_path())
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn write_token(token: &str) -> std::io::Result<()> {
    let path = token_file_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, token)
}

// ─── Usage ────────────────────────────────────────────────────────────────────

fn print_usage() {
    eprintln!(
        r#"more-ai — More AI by Trier OS CLI

Usage:
  more-ai status                                  App and CLI bus status
  more-ai roster                                  List all connected agents
  more-ai ping                                    Check connection
  more-ai mode get                                Show current execution mode
  more-ai mode set <mode>                         Set mode (off|listen|approval|trusted|federated|full_auto)
  more-ai send <target> <command> [--flag value]  Send a CLI command
  more-ai audit verify                            Verify audit chain
  more-ai auth show                               Show token hint
  more-ai auth setup <token>                      Save CLI auth token
  more-ai auth rotate                             Rotate token (requires running app)

Examples:
  more-ai send @more-ai/ide compile_workspace
  more-ai send @more-ai/swarm run --task "write unit tests"
  more-ai send @more-ai/audit verify
  more-ai mode set trusted
"#
    );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

fn main() {
    let args: Vec<String> = env::args().collect();

    if args.len() < 2 {
        print_usage();
        process::exit(1);
    }

    match args[1].as_str() {
        "auth" => handle_auth(&args[2..]),
        "ping" | "status" | "roster" | "mode" | "send" | "audit" => {
            // All live commands go through WS
            handle_live_command(&args[1..]);
        }
        "--help" | "-h" | "help" => {
            print_usage();
        }
        "--version" | "-V" => {
            println!("more-ai 0.1.0 (Phase 2 — Operator Terminal)");
        }
        other => {
            eprintln!("more-ai: unknown command '{other}'. Run 'more-ai --help' for usage.");
            process::exit(1);
        }
    }
}

// ─── Auth commands (no WS needed) ────────────────────────────────────────────

fn handle_auth(args: &[String]) {
    match args.first().map(|s| s.as_str()) {
        Some("show") => match read_token() {
            Some(t) => {
                let hint = if t.len() > 4 {
                    format!("••••{}", &t[t.len() - 4..])
                } else {
                    "••••".into()
                };
                println!("CLI auth token hint: {hint}");
                println!("Token file: {}", token_file_path().display());
            }
            None => {
                eprintln!("No CLI auth token configured.");
                eprintln!("Run: more-ai auth setup <token>");
                eprintln!("Get your token from: More AI → Settings → CLI → Auth Token");
                process::exit(2);
            }
        },
        Some("setup") => {
            let token = match args.get(1) {
                Some(t) => t.trim().to_string(),
                None => {
                    eprintln!("Usage: more-ai auth setup <token>");
                    process::exit(1);
                }
            };
            match write_token(&token) {
                Ok(_) => {
                    println!("✓ CLI auth token saved to {}", token_file_path().display());
                    println!("  You can now use: more-ai status");
                }
                Err(e) => {
                    eprintln!("Failed to write token: {e}");
                    process::exit(1);
                }
            }
        }
        Some("rotate") => {
            // Rotation is done through the app — tell the user
            println!("To rotate the CLI auth token:");
            println!("  1. Open More AI → Settings → CLI");
            println!("  2. Click 'Regenerate Token'");
            println!("  3. Copy the new token");
            println!("  4. Run: more-ai auth setup <new_token>");
        }
        _ => {
            eprintln!("Usage: more-ai auth <show|setup <token>|rotate>");
            process::exit(1);
        }
    }
}

// ─── Live WS commands ────────────────────────────────────────────────────────

fn handle_live_command(args: &[String]) {
    let token = match read_token() {
        Some(t) => t,
        None => {
            eprintln!("✗ No CLI auth token configured.");
            eprintln!("  Run: more-ai auth setup <token>");
            eprintln!("  Get token from: More AI → Settings → CLI → Auth Token");
            process::exit(2);
        }
    };

    // Build the message to send
    let message = build_ws_message(args, &token);

    // Connect and execute via tokio runtime
    let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
    let exit_code = rt.block_on(run_ws_command("ws://127.0.0.1:7876", &token, message));
    process::exit(exit_code);
}

fn build_ws_message(args: &[String], _token: &str) -> serde_json::Value {
    match args[0].as_str() {
        "ping" => serde_json::json!({ "type": "ping" }),
        "status" => serde_json::json!({ "type": "status" }),
        "roster" => serde_json::json!({ "type": "roster" }),
        "mode" => match args.get(1).map(|s| s.as_str()) {
            Some("get") | None => serde_json::json!({ "type": "mode_get" }),
            Some("set") => {
                let mode = args.get(2).cloned().unwrap_or_default();
                serde_json::json!({ "type": "mode_set", "mode": mode })
            }
            Some(other) => {
                eprintln!("more-ai mode: unknown subcommand '{other}'");
                process::exit(1);
            }
        },
        "send" => {
            // more-ai send <target> <command> [--key value ...]
            let target = args.get(1).cloned().unwrap_or_default();
            let command = args.get(2).cloned().unwrap_or_default();

            if target.is_empty() || command.is_empty() {
                eprintln!("Usage: more-ai send <target_agent> <command> [--flag value]");
                process::exit(1);
            }

            // Parse --flag value pairs
            let mut flags: HashMap<String, String> = HashMap::new();
            let mut i = 3;
            while i < args.len() {
                if args[i].starts_with("--") {
                    let key = args[i].trim_start_matches("--").to_string();
                    let val = args.get(i + 1).cloned().unwrap_or_default();
                    flags.insert(key, val);
                    i += 2;
                } else {
                    i += 1;
                }
            }

            serde_json::json!({
                "type": "command",
                "target_agent": target,
                "intent": command.clone(),
                "command": command,
                "flags": flags,
                "permissions": [],
            })
        }
        "audit" => {
            serde_json::json!({
                "type": "command",
                "target_agent": "@more-ai/audit",
                "intent": "verify",
                "command": args.get(1).cloned().unwrap_or_else(|| "verify".into()),
                "flags": {},
                "permissions": [],
            })
        }
        other => {
            eprintln!("more-ai: unknown command '{other}'");
            process::exit(1);
        }
    }
}

async fn run_ws_command(url: &str, token: &str, message: serde_json::Value) -> i32 {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::{connect_async, tungstenite::Message};

    let (mut ws, _) = match connect_async(url).await {
        Ok(c) => c,
        Err(e) => {
            eprintln!("✗ Could not connect to More AI app ({url})");
            eprintln!("  Is More AI running? Error: {e}");
            return 1;
        }
    };

    // Authenticate
    let auth_msg = serde_json::json!({ "type": "auth", "token": token });
    if let Err(e) = ws.send(Message::Text(auth_msg.to_string().into())).await {
        eprintln!("✗ Failed to send auth: {e}");
        return 1;
    }

    // Wait for auth response
    let auth_resp = ws.next().await;
    match auth_resp {
        Some(Ok(Message::Text(text))) => {
            let v: serde_json::Value = serde_json::from_str(text.as_str()).unwrap_or_default();
            match v["type"].as_str() {
                Some("auth_ok") => {
                    let mode = v["mode"].as_str().unwrap_or("unknown");
                    eprintln!("✓ Connected to More AI (mode: {mode})");
                }
                Some("auth_err") => {
                    let reason = v["reason"].as_str().unwrap_or("invalid token");
                    eprintln!("✗ Authentication failed: {reason}");
                    eprintln!("  Run: more-ai auth setup <token>");
                    return 2;
                }
                _ => {
                    eprintln!("✗ Unexpected auth response: {text}");
                    return 1;
                }
            }
        }
        Some(Err(e)) => {
            eprintln!("✗ WS error during auth: {e}");
            return 1;
        }
        _ => {
            eprintln!("✗ Connection closed before auth response");
            return 1;
        }
    }

    // Send the actual command
    if let Err(e) = ws.send(Message::Text(message.to_string().into())).await {
        eprintln!("✗ Failed to send command: {e}");
        return 1;
    }

    // Read response
    let resp = ws.next().await;
    match resp {
        Some(Ok(Message::Text(text))) => {
            let v: serde_json::Value = serde_json::from_str(text.as_str()).unwrap_or_default();
            print_response(&v);
            match v["type"].as_str() {
                Some("error") => 3,
                Some("auth_err") => 2,
                _ => 0,
            }
        }
        Some(Err(e)) => {
            eprintln!("✗ WS error reading response: {e}");
            1
        }
        _ => {
            eprintln!("✗ Connection closed before response");
            1
        }
    }
}

fn print_response(v: &serde_json::Value) {
    match v["type"].as_str() {
        Some("pong") => println!("✓ pong — More AI is running"),
        Some("status") => {
            println!("More AI Status");
            println!(
                "  Mode:               {}",
                v["mode"].as_str().unwrap_or("?")
            );
            println!("  Pending approvals:  {}", v["pending_approvals"]);
            println!(
                "  Connected from:     {}",
                v["connected_from"].as_str().unwrap_or("?")
            );
            if let Some(t) = v.get("transport") {
                println!("  Transports:");
                println!("    internal_bus:      {}", t["internal_bus"]);
                println!("    operator_terminal: {}", t["operator_terminal"]);
                println!("    websocket_bridge:  {}", t["websocket_bridge"]);
                println!("    mcp_server:        {}", t["mcp_server"]);
                println!("    p2p_channel:       {}", t["p2p_channel"]);
            }
        }
        Some("roster") => {
            println!("CLI Roster:");
            if let Some(agents) = v["agents"].as_array() {
                for a in agents {
                    let online_marker = if a["online"].as_bool().unwrap_or(false) {
                        "●"
                    } else {
                        "○"
                    };
                    println!(
                        "  {online_marker} {} — {} ({})",
                        a["target_prefix"].as_str().unwrap_or("?"),
                        a["label"].as_str().unwrap_or("?"),
                        a["transport"].as_str().unwrap_or("?"),
                    );
                }
            }
        }
        Some("mode") => {
            let changed = v["changed"].as_bool().unwrap_or(false);
            let mode = v["mode"].as_str().unwrap_or("?");
            if changed {
                println!("✓ CLI mode set to: {mode}");
            } else {
                println!("CLI mode: {mode}");
            }
        }
        Some("response") => {
            let status = v["status"].as_str().unwrap_or("?");
            let result = v["result"].as_str().unwrap_or("");
            let error = v["error"].as_str().unwrap_or("");
            let cmd_id = v["command_id"].as_str().unwrap_or("?");

            if status == "completed" {
                println!("✓ {status} [{cmd_id}]");
                if !result.is_empty() {
                    println!("{result}");
                }
            } else {
                eprintln!("✗ {status} [{cmd_id}]");
                if !error.is_empty() {
                    eprintln!("  {error}");
                }
            }
        }
        Some("error") => {
            eprintln!("✗ Error: {}", v["reason"].as_str().unwrap_or("unknown"));
        }
        _ => {
            println!(
                "{}",
                serde_json::to_string_pretty(v).unwrap_or_else(|_| v.to_string())
            );
        }
    }
}
